/**
 * A fake Immich server for tests, held to Immich's own OpenAPI spec
 * (test/fixtures/immich-openapi.json, refreshed by scripts/update-immich-spec.mjs).
 *
 * Every request is checked against the spec: unknown endpoints, query
 * parameters or body fields, wrong types or enum values, and fields the spec
 * marks deprecated are all recorded as violations. Every response the mock
 * sends is validated against the spec's response schema too, so the mock
 * can't drift into returning a shape the real server doesn't.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'astro/zod';
import sharp from 'sharp';

const spec = JSON.parse(readFileSync(new URL('./fixtures/immich-openapi.json', import.meta.url), 'utf8'));
const schemas: Record<string, any> = spec.components.schemas;

/**
 * OpenAPI 3.0 → JSON Schema that zod's fromJSONSchema understands:
 * `nullable: true` becomes `anyOf [..., null]`, and component refs become $defs.
 */
function toJsonSchema(node: any): any {
  if (Array.isArray(node)) return node.map(toJsonSchema);
  if (!node || typeof node !== 'object') return node;
  const out = Object.fromEntries(
    Object.entries(node).map(([k, v]) => [
      k,
      k === '$ref' ? (v as string).replace('#/components/schemas/', '#/$defs/') : toJsonSchema(v),
    ]),
  );
  // zod builds `pattern` regexes without the u flag, so \p{...} classes (in
  // Immich's email pattern) never match. Drop those patterns: the field is
  // still type-checked, plus zod's format check where the spec gives one
  // (v3 had format: email on it, v4 doesn't). The loader never reads emails.
  if (typeof out.pattern === 'string' && out.pattern.includes('\\p{')) delete out.pattern;
  if (out.nullable !== true) return out;
  const { nullable: _, description: __, deprecated: ___, ...rest } = out;
  return { anyOf: [rest, { type: 'null' }] };
}
const $defs = toJsonSchema(schemas);

const compiled = new Map<string, z.ZodType>();
function validatorFor(schema: object): z.ZodType {
  const key = JSON.stringify(schema);
  let zod = compiled.get(key);
  if (!zod) {
    zod = z.fromJSONSchema({ $defs, ...toJsonSchema(schema) } as any) as z.ZodType;
    compiled.set(key, zod);
  }
  return zod;
}

/** null if valid, else a readable list of problems. */
function problems(schema: object, value: unknown): string | null {
  const r = validatorFor(schema).safeParse(value);
  return r.success ? null : r.error.issues.map((i) => `${i.path.join('.') || '(value)'}: ${i.message}`).join('; ');
}

/** Paths to fields the client sent that the spec marks `deprecated`. */
function deprecatedFields(value: unknown, schema: any, at = ''): string[] {
  if (!schema || value === null || typeof value !== 'object') return [];
  if (schema.$ref) return deprecatedFields(value, schemas[schema.$ref.split('/').pop()], at);
  if (schema.allOf) return schema.allOf.flatMap((part: any) => deprecatedFields(value, part, at));
  if (Array.isArray(value)) return value.flatMap((v, i) => deprecatedFields(v, schema.items, `${at}[${i}]`));
  const out: string[] = [];
  for (const [k, v] of Object.entries(value)) {
    const prop = schema.properties?.[k];
    if (!prop) continue;
    const resolved = prop.$ref ? schemas[prop.$ref.split('/').pop()] : prop;
    if (prop.deprecated || resolved?.deprecated) out.push(`${at}.${k}`.replace(/^\./, ''));
    out.push(...deprecatedFields(v, prop, `${at}.${k}`));
  }
  return out;
}

export interface MockPhoto {
  id: string;
  type?: 'IMAGE' | 'VIDEO';
  isTrashed?: boolean;
  visibility?: 'archive' | 'timeline' | 'hidden' | 'locked';
  /** When it was taken (local time, no zone), drives ordering. */
  localDateTime: string;
  width: number;
  height: number;
  checksum?: string;
  updatedAt?: string;
  /** Immich tag values, e.g. "Film stock: Kodak Tri-X 400". */
  tags?: string[];
  exif?: Partial<Record<'make' | 'model' | 'lensModel' | 'exposureTime' | 'city' | 'state' | 'country' | 'description', string>> &
    Partial<Record<'fNumber' | 'focalLength' | 'iso' | 'latitude' | 'longitude', number>>;
}

export interface MockAlbum {
  id: string;
  albumName: string;
  photos: MockPhoto[];
  /** The album's cover in Immich; defaults to its first photo, as Immich does. */
  thumbnailId?: string | null;
  description?: string | null; // v4 allows null (v5 will always send null for none)
}

export interface Mock {
  url: string;
  apiKey: string;
  /** Every request, as `METHOD /path?query`. */
  requests: string[];
  /** Spec violations by the client (or the mock); tests assert this is empty. */
  violations: string[];
  /** Asset IDs whose image bytes were downloaded. */
  downloads: string[];
  albums: Map<string, MockAlbum>;
  /** Most results /search/metadata returns per page, to exercise cursor paging. */
  pageCap: number;
  close(): Promise<void>;
}

const OWNER = {
  id: randomUUID(),
  name: 'Test Owner',
  email: 'owner@example.com',
  avatarColor: 'primary',
  profileImagePath: '',
  profileChangedAt: '2024-01-01T00:00:00.000Z',
};

function assetDto(p: MockPhoto, withExif: boolean) {
  const iso = `${p.localDateTime}.000Z`;
  const e = p.exif ?? {};
  return {
    id: p.id,
    type: p.type ?? 'IMAGE',
    checksum: p.checksum ?? Buffer.from(p.id).toString('base64'),
    thumbhash: null,
    createdAt: iso,
    fileCreatedAt: iso,
    fileModifiedAt: iso,
    localDateTime: iso,
    updatedAt: p.updatedAt ?? iso,
    duration: p.type === 'VIDEO' ? 5000 : null,
    hasMetadata: true,
    width: p.width,
    height: p.height,
    isArchived: p.visibility === 'archive',
    isEdited: false,
    isFavorite: false,
    isOffline: false,
    isTrashed: p.isTrashed ?? false,
    visibility: p.visibility ?? 'timeline',
    originalFileName: `${p.id}.jpg`,
    originalPath: `/library/${p.id}.jpg`,
    ownerId: OWNER.id,
    ...(withExif
      ? {
          exifInfo: {
            make: e.make ?? null,
            model: e.model ?? null,
            lensModel: e.lensModel ?? null,
            fNumber: e.fNumber ?? null,
            focalLength: e.focalLength ?? null,
            iso: e.iso ?? null,
            exposureTime: e.exposureTime ?? null,
            dateTimeOriginal: iso,
            latitude: e.latitude ?? null,
            longitude: e.longitude ?? null,
            city: e.city ?? null,
            state: e.state ?? null,
            country: e.country ?? null,
            description: e.description ?? null,
            exifImageWidth: p.width,
            exifImageHeight: p.height,
          },
        }
      : {}),
  };
}

/** A JPEG carrying the EXIF/GPS a real preview might, so tests can check it's stripped. */
async function jpeg(p: MockPhoto, longEdge: number) {
  const scale = Math.min(1, longEdge / Math.max(p.width, p.height));
  const width = Math.round(p.width * scale);
  const height = Math.round(p.height * scale);
  const seed = parseInt(p.id.slice(0, 6), 16);
  return sharp({
    create: { width, height, channels: 3, background: { r: seed & 255, g: (seed >> 8) & 255, b: (seed >> 16) & 255 } },
  })
    .jpeg()
    .withExif({
      IFD0: { Make: 'MockCam', Model: 'Secret Model', ImageDescription: p.id },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '40/1 26/1 4630/100', GPSLongitudeRef: 'W', GPSLongitude: '79/1 58/1 5600/100' },
    })
    .toBuffer();
}

function matchRoute(method: string, pathname: string) {
  for (const [template, ops] of Object.entries<any>(spec.paths)) {
    const names: string[] = [];
    const re = new RegExp(
      `^/api${template.replace(/\{(\w+)\}/g, (_, n) => (names.push(n), '([^/]+)'))}$`,
    );
    const m = pathname.match(re);
    if (m && ops[method]) {
      return { template, op: ops[method], params: Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(m[i + 1])])) };
    }
  }
  return null;
}

/** Check path/query parameters against the operation's spec. */
function checkParams(label: string, op: any, pathParams: Record<string, string>, query: URLSearchParams, violations: string[]) {
  const declared = new Map<string, any>(op.parameters.map((p: any) => [`${p.in}:${p.name}`, p]));
  for (const key of query.keys()) {
    if (!declared.has(`query:${key}`)) violations.push(`${label}: unknown query parameter "${key}"`);
  }
  for (const p of declared.values()) {
    const raw = p.in === 'path' ? pathParams[p.name] : query.get(p.name);
    if (raw == null) {
      if (p.required) violations.push(`${label}: missing required ${p.in} parameter "${p.name}"`);
      continue;
    }
    if (p.deprecated) violations.push(`${label}: deprecated parameter "${p.name}"`);
    const schema = p.schema.$ref ? schemas[p.schema.$ref.split('/').pop()] : p.schema;
    const value = schema.type === 'boolean' ? (raw === 'true' ? true : raw === 'false' ? false : raw) : raw;
    const problem = problems(p.schema, value);
    if (problem) violations.push(`${label}: ${p.in} parameter "${p.name}"=${raw} ${problem}`);
  }
}

async function readJson(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
}

export async function startMockImmich(albums: MockAlbum[], options: { pageCap?: number } = {}): Promise<Mock> {
  const apiKey = 'test-key';
  const mock = {
    url: '',
    close: async () => {},
    apiKey,
    requests: [],
    violations: [],
    downloads: [],
    albums: new Map(albums.map((a) => [a.id, a])),
    pageCap: options.pageCap ?? 3,
  } as Mock;

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://mock');
    const method = req.method!.toLowerCase();
    const label = `${req.method} ${url.pathname}`;
    mock.requests.push(`${req.method} ${url.pathname}${url.search}`);

    const send = (status: number, body: unknown, responseSchema?: object) => {
      if (responseSchema) {
        const p = problems(responseSchema, body);
        if (p) mock.violations.push(`MOCK BUG ${label} response: ${p}`);
      }
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };

    try {
      const route = matchRoute(method, url.pathname);
      if (!route) {
        mock.violations.push(`${label}: not an endpoint the spec has (or not one the loader is expected to use)`);
        return send(404, { message: 'Not Found' });
      }
      if (req.headers['x-api-key'] !== apiKey) return send(401, { message: 'Invalid API key' });

      checkParams(label, route.op, route.params, url.searchParams, mock.violations);
      // Immich v4 no longer parses form bodies: JSON requests must say so.
      if (method === 'post' && !String(req.headers['content-type'] ?? '').startsWith('application/json')) {
        mock.violations.push(`${label}: request body sent without Content-Type: application/json`);
        return send(400, { message: 'Unsupported content type' });
      }
      const body = await readJson(req);
      const bodySchema = route.op.requestBody?.content?.['application/json']?.schema;
      if (bodySchema) {
        const p = problems(bodySchema, body);
        if (p) mock.violations.push(`${label} body: ${p}`);
        for (const f of deprecatedFields(body, bodySchema)) mock.violations.push(`${label} body: deprecated field "${f}"`);
      } else if (body !== undefined) {
        mock.violations.push(`${label}: sent a body the endpoint doesn't take`);
      }
      const ok = route.op.responses['200']?.content?.['application/json']?.schema;

      switch (route.template) {
        case '/albums/{id}': {
          const album = mock.albums.get(route.params.id);
          if (!album) return send(400, { message: 'Not found or no album.read access' });
          return send(
            200,
            {
              id: album.id,
              albumName: album.albumName,
              // Immich 3 sends "" for no description; v4 may send null.
              description: album.description === null ? null : (album.description ?? ''),
              isPinned: false,
              // UTC form of the earliest photo's local time, as Immich reports it.
              ...(album.photos.length
                ? { startDate: `${album.photos.map((p) => p.localDateTime).sort()[0]}.000Z` }
                : {}),
              albumThumbnailAssetId: album.thumbnailId !== undefined ? album.thumbnailId : (album.photos[0]?.id ?? null),
              albumUsers: [{ role: 'editor', user: OWNER }],
              // Immich doesn't count trashed assets in an album.
              assetCount: album.photos.filter((p) => !p.isTrashed).length,
              createdAt: '2024-01-01T00:00:00.000Z',
              updatedAt: '2024-01-01T00:00:00.000Z',
              hasSharedLink: false,
              isActivityEnabled: true,
              shared: false,
            },
            ok,
          );
        }

        case '/search/metadata': {
          const { filter = {}, orderBy = {}, size = 250, cursor, withExif = false, ...rest } = body ?? {};
          // Fail loudly if the loader starts relying on search features the mock doesn't model.
          const unmodelled = [...Object.keys(filter).filter((k) => k !== 'albumIds'), ...Object.keys(rest)];
          if (unmodelled.length) mock.violations.push(`MOCK GAP: /search/metadata ${unmodelled.join(', ')} not modelled`);

          const ids: string[] = filter.albumIds?.any ?? [];
          let items = [...mock.albums.values()]
            .filter((a) => ids.length === 0 || ids.includes(a.id))
            .flatMap((a) => a.photos)
            .filter((p) => !p.isTrashed && (p.visibility ?? 'timeline') !== 'hidden' && p.visibility !== 'locked');
          const field = orderBy.field ?? 'fileCreatedAt';
          const dir = (orderBy.direction ?? 'desc') === 'asc' ? 1 : -1;
          if (field !== 'localDateTime' && field !== 'fileCreatedAt') mock.violations.push(`MOCK GAP: orderBy ${field}`);
          items.sort((a, b) => dir * a.localDateTime.localeCompare(b.localDateTime));

          const start = cursor ? Number(Buffer.from(cursor, 'base64url').toString()) : 0;
          const pageSize = Math.min(size, mock.pageCap);
          const page = items.slice(start, start + pageSize);
          const more = start + pageSize < items.length;
          return send(
            200,
            {
              albums: { count: 0, total: 0, items: [], facets: [] },
              assets: {
                count: page.length,
                total: items.length,
                items: page.map((p) => assetDto(p, withExif)),
                facets: [],
                nextCursor: more ? Buffer.from(String(start + pageSize)).toString('base64url') : null,
                nextPage: null,
              },
            },
            ok,
          );
        }

        case '/assets/{id}': {
          const photo = [...mock.albums.values()].flatMap((a) => a.photos).find((p) => p.id === route.params.id);
          if (!photo) return send(400, { message: 'Not found or no asset.read access' });
          const now = '2024-01-01T00:00:00.000Z';
          return send(
            200,
            {
              ...assetDto(photo, true),
              owner: OWNER,
              tags: (photo.tags ?? []).map((value) => ({ id: randomUUID(), name: value.split('/').pop(), value, createdAt: now, updatedAt: now })),
            },
            ok,
          );
        }

        case '/assets/{id}/thumbnail': {
          const photo = [...mock.albums.values()].flatMap((a) => a.photos).find((p) => p.id === route.params.id);
          if (!photo) return send(400, { message: 'Not found or no asset.view access' });
          const size = url.searchParams.get('size') ?? 'thumbnail';
          if (size !== 'preview' && size !== 'thumbnail') {
            // fullsize/original may redirect to a download, which needs asset.download.
            mock.violations.push(`${label}: size=${size} needs more than asset.view`);
          }
          mock.downloads.push(photo.id);
          const bytes = await jpeg(photo, size === 'preview' ? 1440 : 250);
          return res.writeHead(200, { 'content-type': 'image/jpeg' }).end(bytes);
        }
      }
      send(500, { message: 'unhandled' });
    } catch (err) {
      mock.violations.push(`MOCK ERROR ${label}: ${(err as Error).stack}`);
      if (!res.headersSent) send(500, { message: 'mock error' });
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  mock.url = `http://127.0.0.1:${port}`;
  mock.close = () => new Promise((resolve) => server.close(() => resolve()));
  return mock;
}
