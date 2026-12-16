/**
 * Build-time Immich gallery loader.
 *
 * Gallery pages live in src/content/galleries/*.md. Each file names an Immich
 * album; at build (and dev start) this loader:
 *   1. fetches the album's assets from Immich (API key auth),
 *   2. downloads Immich's "preview" rendition of each photo,
 *   3. resizes it with sharp into a few WebP widths with ALL metadata stripped,
 *      writing them to public/_gallery/ (gitignored, copied into dist/),
 *   4. attaches only the EXIF fields the gallery's frontmatter allows.
 *
 * Nothing from Immich is fetched at runtime, and EXIF that isn't allowed by
 * frontmatter never reaches page data or image files.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';
import { glob } from 'astro/loaders';
import type { Loader, LoaderContext } from 'astro/loaders';

/** Output widths. Immich previews are ~1440px on the long edge by default. */
const WIDTHS = [480, 960, 1440] as const;
const CONCURRENCY = 6;
const PUBLIC_SUBDIR = '_gallery';

export type LocationLevel = 'none' | 'country' | 'region' | 'city' | 'coarse';
export type CameraField = 'camera' | 'lens' | 'focalLength' | 'aperture' | 'shutter' | 'iso';

export interface GalleryConfig {
  title: string;
  albumId: string;
  draft: boolean;
  cover?: string;
  order: 'asc' | 'desc';
  exif: { camera: CameraField[]; location: LocationLevel; date: boolean };
  overrides: Record<string, { hide?: boolean; alt?: string; location?: LocationLevel }>;
}

export interface GalleryPhoto {
  key: string;
  alt: string;
  caption?: string;
  width: number;
  height: number;
  src: string;
  srcset: string;
  takenAt?: string;
  camera: string[];
  location?: { label?: string; lat?: number; lon?: number };
}

interface ImmichExif {
  make?: string | null;
  model?: string | null;
  lensModel?: string | null;
  fNumber?: number | null;
  focalLength?: number | null;
  iso?: number | null;
  exposureTime?: string | null;
  dateTimeOriginal?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  description?: string | null;
}

interface ImmichAsset {
  id: string;
  type: string;
  checksum: string;
  thumbhash?: string | null;
  isTrashed?: boolean;
  fileCreatedAt?: string;
  exifInfo?: ImmichExif;
}

function loadImmichEnv() {
  // Locally, read .env; on Cloudflare Pages these come from build env vars.
  try {
    if (existsSync('.env')) process.loadEnvFile('.env');
  } catch {
    /* ignore malformed .env; missing vars are reported below */
  }
  const url = process.env.IMMICH_URL?.replace(/\/+$/, '');
  const apiKey = process.env.IMMICH_API_KEY;
  return url && apiKey ? { url, apiKey } : null;
}

async function immich<T>(env: { url: string; apiKey: string }, apiPath: string): Promise<T> {
  const res = await fetch(`${env.url}/api${apiPath}`, {
    headers: { 'x-api-key': env.apiKey, accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Immich ${apiPath} → HTTP ${res.status} ${res.statusText}`);
  }
  return (await res.json()) as T;
}

async function immichBytes(env: { url: string; apiKey: string }, apiPath: string): Promise<Buffer> {
  const res = await fetch(`${env.url}/api${apiPath}`, { headers: { 'x-api-key': env.apiKey } });
  if (!res.ok) throw new Error(`Immich ${apiPath} → HTTP ${res.status} ${res.statusText}`);
  return Buffer.from(await res.arrayBuffer());
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

function cameraFields(exif: ImmichExif, fields: CameraField[]): string[] {
  const out: string[] = [];
  for (const field of fields) {
    switch (field) {
      case 'camera': {
        const make = exif.make?.trim();
        const model = exif.model?.trim();
        if (model) out.push(make && !model.toLowerCase().startsWith(make.toLowerCase()) ? `${make} ${model}` : model);
        break;
      }
      case 'lens':
        if (exif.lensModel) out.push(exif.lensModel.trim());
        break;
      case 'focalLength':
        if (exif.focalLength) out.push(`${Math.round(exif.focalLength)}mm`);
        break;
      case 'aperture':
        if (exif.fNumber) out.push(`ƒ/${exif.fNumber}`);
        break;
      case 'shutter':
        if (exif.exposureTime) out.push(`${exif.exposureTime}s`);
        break;
      case 'iso':
        if (exif.iso) out.push(`ISO ${exif.iso}`);
        break;
    }
  }
  return out;
}

function locationFor(exif: ImmichExif, level: LocationLevel): GalleryPhoto['location'] {
  const parts = (...xs: (string | null | undefined)[]) => xs.filter(Boolean).join(', ') || undefined;
  switch (level) {
    case 'none':
      return undefined;
    case 'country':
      return exif.country ? { label: exif.country } : undefined;
    case 'region':
      return exif.state || exif.country ? { label: parts(exif.state, exif.country) } : undefined;
    case 'city':
      return exif.city || exif.country ? { label: parts(exif.city, exif.state, exif.country) } : undefined;
    case 'coarse': {
      // Two decimal places ≈ 1.1 km: enough for "where on the trip", not which building.
      const round = (n: number) => Math.round(n * 100) / 100;
      const label = parts(exif.city, exif.state, exif.country);
      if (exif.latitude == null || exif.longitude == null) return label ? { label } : undefined;
      return { label, lat: round(exif.latitude), lon: round(exif.longitude) };
    }
  }
}

async function buildGallery(
  ctx: LoaderContext,
  env: { url: string; apiKey: string },
  slug: string,
  cfg: GalleryConfig,
): Promise<{ photos: GalleryPhoto[]; coverKey?: string }> {
  const album = await immich<{ albumName: string; assets?: ImmichAsset[] }>(env, `/albums/${cfg.albumId}`);
  if (!Array.isArray(album.assets)) {
    throw new Error(`Immich album ${cfg.albumId} response has no "assets" list; this Immich version's API may differ.`);
  }

  const candidates = album.assets.filter(
    (a) => a.type === 'IMAGE' && !a.isTrashed && !cfg.overrides[a.id]?.hide,
  );
  // Album listings may omit EXIF; fetch full asset details to be sure.
  const assets = await mapLimit(candidates, CONCURRENCY, (a) =>
    a.exifInfo ? Promise.resolve(a) : immich<ImmichAsset>(env, `/assets/${a.id}`),
  );

  const outDir = path.join(fileURLToPath(ctx.config.publicDir), PUBLIC_SUBDIR, slug);
  await mkdir(outDir, { recursive: true });
  const keep = new Set<string>();

  const photos = await mapLimit(assets, CONCURRENCY, async (asset) => {
    const exif = asset.exifInfo ?? {};
    const override = cfg.overrides[asset.id] ?? {};
    // File names are a hash, so Immich asset IDs never appear in the public site,
    // and change whenever the photo does (safe to cache as immutable).
    const key = createHash('sha256')
      .update(`${asset.id}:${asset.checksum}:${asset.thumbhash ?? ''}`)
      .digest('hex')
      .slice(0, 16);
    const files = WIDTHS.map((w) => `${key}-${w}.webp`);
    files.forEach((f) => keep.add(f));

    let width: number;
    let height: number;
    const metaFile = `${key}.json`;
    keep.add(metaFile);
    const metaPath = path.join(outDir, metaFile);

    if (files.every((f) => existsSync(path.join(outDir, f))) && existsSync(metaPath)) {
      ({ width, height } = JSON.parse(await readFile(metaPath, 'utf8')));
    } else {
      const source = await immichBytes(env, `/assets/${asset.id}/thumbnail?size=preview`);
      const base = sharp(source).rotate(); // respect orientation; output has no metadata
      const meta = await base.metadata();
      const srcW = meta.autoOrient?.width ?? meta.width ?? 0;
      const srcH = meta.autoOrient?.height ?? meta.height ?? 0;
      await Promise.all(
        WIDTHS.map((w) =>
          base
            .clone()
            .resize({ width: w, withoutEnlargement: true })
            .webp({ quality: 80 })
            .toFile(path.join(outDir, `${key}-${w}.webp`)),
        ),
      );
      const largest = Math.min(srcW, WIDTHS[WIDTHS.length - 1]);
      width = largest;
      height = Math.round((srcH / srcW) * largest);
      await writeFile(metaPath, JSON.stringify({ width, height }));
    }

    const urlBase = `/${PUBLIC_SUBDIR}/${slug}`;
    // Widths below the image's real width, plus the first one that reaches it
    // (that file was capped at the real width by withoutEnlargement).
    const cut = WIDTHS.findIndex((w) => w >= width);
    const usable = cut === -1 ? [...WIDTHS] : WIDTHS.slice(0, cut + 1);
    const caption = exif.description?.trim() || undefined;

    const photo: GalleryPhoto = {
      key,
      alt: override.alt ?? caption ?? '',
      caption,
      width,
      height,
      src: `${urlBase}/${key}-${usable[usable.length - 1]}.webp`,
      srcset: usable.map((w) => `${urlBase}/${key}-${w}.webp ${Math.min(w, width)}w`).join(', '),
      takenAt: cfg.exif.date ? (exif.dateTimeOriginal ?? undefined) : undefined,
      camera: cameraFields(exif, cfg.exif.camera),
      location: locationFor(exif, override.location ?? cfg.exif.location),
    };
    return { photo, isCover: asset.id === cfg.cover, sortAt: exif.dateTimeOriginal ?? asset.fileCreatedAt ?? '' };
  });

  // Remove renditions of photos no longer in the album.
  for (const f of await readdir(outDir)) {
    if (!keep.has(f)) await rm(path.join(outDir, f));
  }

  photos.sort((a, b) => a.sortAt.localeCompare(b.sortAt) * (cfg.order === 'desc' ? -1 : 1));
  const result = photos.map((p) => p.photo);
  result.forEach((p, i) => {
    if (!p.alt) p.alt = `${cfg.title}, photo ${i + 1} of ${result.length}`;
  });

  if (cfg.cover && !photos.some((p) => p.isCover)) {
    ctx.logger.warn(`${slug}: cover ${cfg.cover} is not a visible photo in the album; using the first photo.`);
  }
  ctx.logger.info(`${slug}: ${result.length} photos from "${album.albumName}"`);
  return { photos: result, coverKey: photos.find((p) => p.isCover)?.photo.key };
}

export function immichGalleryLoader(options: { base: string }): Loader {
  const inner = glob({ pattern: '**/[^_]*.md', base: options.base });

  return {
    name: 'immich-gallery-loader',
    load: async (ctx) => {
      const env = loadImmichEnv();
      const isBuild = process.env.NODE_ENV === 'production';
      const pending: Promise<void>[] = [];

      const enrich = async (entry: Parameters<typeof ctx.store.set>[0]) => {
        const cfg = entry.data as unknown as GalleryConfig;
        if (cfg.draft) return;
        if (!env) {
          const msg = 'IMMICH_URL / IMMICH_API_KEY not set; galleries will have no photos.';
          if (isBuild) throw new Error(msg);
          ctx.logger.warn(msg);
          return;
        }
        try {
          const built = await buildGallery(ctx, env, entry.id, cfg);
          ctx.store.set({ ...entry, data: { ...entry.data, ...built }, digest: `${entry.digest}:gallery` });
        } catch (err) {
          // Fail the production build rather than deploy an empty gallery.
          if (isBuild) throw err;
          ctx.logger.error(`${entry.id}: ${(err as Error).message}`);
        }
      };

      // Let Astro's glob loader parse frontmatter and render the markdown body;
      // intercept each entry it stores so we can add the photos to it.
      const store = {
        ...ctx.store,
        set: (entry: Parameters<typeof ctx.store.set>[0]) => {
          const changed = ctx.store.set(entry);
          if (changed) pending.push(enrich(entry));
          return changed;
        },
      };

      await inner.load({ ...ctx, store });
      await Promise.all(pending);
    },
  };
}
