#!/usr/bin/env node
// Creates src/content/galleries/<slug>.md for an Immich album. Used by the
// "New gallery" GitHub Actions workflow; also runnable locally:
//
//   node scripts/new-gallery.mjs --album <Immich album URL or ID> [--slug iceland-2026] \
//     [--camera none|basic|full] [--location none|country|region|city|coarse] [--draft]
//
// Without --slug, the URL name is made from the album's name in Immich
// ("Iceland 2026" → iceland-2026), which needs IMMICH_URL and IMMICH_API_KEY
// (album.read). The name is fixed in the file name, so renaming the album
// later doesn't change the URL.
//
// The file only needs the album ID: title, description and date come from the
// Immich album at build time (set them in the file to override).
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

export const CAMERA_PRESETS = {
  none: [],
  basic: ['camera', 'lens', 'film'],
  full: ['camera', 'lens', 'film', 'focalLength', 'aperture', 'shutter', 'iso'],
};
export const LOCATIONS = ['none', 'country', 'region', 'city', 'coarse'];
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** "Café & Bars: Lisbon 2025!" → "cafe-bars-lisbon-2025". Empty if nothing usable is left. */
export function slugify(name) {
  return String(name ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // drop accents
    .toLowerCase()
    .replace(/['’]/g, '') // "Caleb's" → calebs, not caleb-s
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
}

export function albumIdFrom(album) {
  const albumId = String(album ?? '').match(UUID)?.[0]?.toLowerCase();
  if (!albumId) throw new Error(`No Immich album ID found in "${album}". Paste the album's URL or ID.`);
  return albumId;
}

/** Reads the album's name from Immich. */
export async function fetchAlbumName(albumId, env = process.env) {
  const url = env.IMMICH_URL?.trim().replace(/\/+$/, '');
  const apiKey = env.IMMICH_API_KEY?.trim();
  if (!url || !apiKey) {
    throw new Error('Give a URL name (--slug), or set IMMICH_URL and IMMICH_API_KEY so it can be made from the album name.');
  }
  const res = await fetch(`${url}/api/albums/${albumId}`, { headers: { 'x-api-key': apiKey, accept: 'application/json' } });
  if (!res.ok) {
    const why = res.status === 401 || res.status === 403 ? ' (check the API key and that it has album.read)' : res.status === 400 || res.status === 404 ? ' (is the album ID right?)' : '';
    throw new Error(`Immich returned ${res.status} for album ${albumId}${why}.`);
  }
  return (await res.json()).albumName;
}

/** The URL name: the one given, else one made from the album's Immich name. */
export async function resolveSlug({ album, slug }, env = process.env) {
  if (String(slug ?? '').trim()) return slug;
  const name = await fetchAlbumName(albumIdFrom(album), env);
  const made = slugify(name);
  if (!made) throw new Error(`Couldn't make a URL name from the album name "${name}". Give one with --slug.`);
  return made;
}

/** Validates the inputs and returns the gallery file's name and contents. */
export function galleryFile({ album, slug, camera = 'basic', location = 'none', draft = false }) {
  // Accept a full album URL (…/albums/<id>, possibly with ?query) or a bare ID.
  const albumId = albumIdFrom(album);
  slug = String(slug ?? '').trim().toLowerCase();
  if (!SLUG.test(slug)) {
    throw new Error(`URL name "${slug}" must be lowercase letters, numbers and dashes, e.g. iceland-2026.`);
  }
  if (!(camera in CAMERA_PRESETS)) throw new Error(`camera must be one of: ${Object.keys(CAMERA_PRESETS).join(', ')}`);
  if (!LOCATIONS.includes(location)) throw new Error(`location must be one of: ${LOCATIONS.join(', ')}`);

  const lines = [
    '---',
    '# Title, description and date come from the Immich album. Set title:,',
    '# description: or date: here to override them. See _example.md for more.',
    `albumId: ${albumId}`,
    ...(draft ? ['draft: true'] : []),
    'exif:',
    `  camera: [${CAMERA_PRESETS[camera].join(', ')}]`,
    `  location: ${location}`,
    '---',
    '',
  ];
  return { fileName: `${slug}.md`, contents: lines.join('\n'), albumId, slug };
}

async function main() {
  const { values } = parseArgs({
    options: {
      album: { type: 'string' },
      slug: { type: 'string' },
      camera: { type: 'string', default: 'basic' },
      location: { type: 'string', default: 'none' },
      draft: { type: 'boolean', default: false },
      dir: { type: 'string', default: 'src/content/galleries' },
    },
  });
  const slug = await resolveSlug(values);
  const { fileName, contents } = galleryFile({ ...values, slug });
  const file = path.join(values.dir, fileName);
  if (existsSync(file)) throw new Error(`${file} already exists. Pick another URL name.`);
  await mkdir(values.dir, { recursive: true });
  await writeFile(file, contents);
  console.log(file);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
