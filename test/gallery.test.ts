import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { buildGallery, filmStockFrom, type GalleryConfig } from '../src/lib/immich-gallery-loader.ts';
import { startMockImmich, type Mock, type MockAlbum, type MockPhoto } from './immich-mock.ts';

const photo = (localDateTime: string, extra: Partial<MockPhoto> = {}): MockPhoto => ({
  id: randomUUID(),
  localDateTime,
  width: 6000,
  height: 4000,
  exif: {
    make: 'FUJIFILM',
    model: 'GFX100RF',
    lensModel: 'GF 35mm',
    fNumber: 4,
    focalLength: 35,
    iso: 400,
    exposureTime: '1/250',
    latitude: 40.441234,
    longitude: -79.982345,
    city: 'Pittsburgh',
    state: 'Pennsylvania',
    country: 'United States of America',
  },
  ...extra,
});

const config = (albumId: string, extra: Partial<GalleryConfig> = {}): GalleryConfig => ({
  title: 'Test Trip',
  albumId,
  draft: false,
  order: 'asc',
  exif: { camera: [], location: 'none', date: false },
  overrides: {},
  ...extra,
});

let mock: Mock;
let album: MockAlbum;
let publicDir: string;
const logs: string[] = [];
const ctx = () => ({
  logger: { info: (m: string) => logs.push(`info ${m}`), warn: (m: string) => logs.push(`warn ${m}`) },
  config: { publicDir: pathToFileURL(publicDir + path.sep) },
});
const env = () => ({ url: mock.url, apiKey: mock.apiKey });
const outDir = (slug: string) => path.join(publicDir, '_gallery', slug);

before(async () => {
  mock = await startMockImmich([]);
});
after(async () => {
  await mock.close();
});

beforeEach(async () => {
  publicDir = await mkdtemp(path.join(tmpdir(), 'gallery-test-'));
  album = {
    id: randomUUID(),
    albumName: 'Test album',
    photos: [
      photo('2024-06-03T10:00:00', { exif: { description: 'Third, with a caption' } }),
      photo('2024-06-01T10:00:00'),
      photo('2024-06-02T10:00:00', { width: 3000, height: 4500 }), // portrait
      photo('2024-06-04T10:00:00', { width: 400, height: 300 }), // smaller than every output width
      photo('2024-06-05T10:00:00', { type: 'VIDEO' }),
      photo('2024-06-06T10:00:00', { isTrashed: true }),
      photo('2024-06-07T10:00:00'),
    ],
  };
  mock.albums.clear();
  mock.albums.set(album.id, album);
  mock.requests.length = 0;
  mock.violations.length = 0;
  mock.downloads.length = 0;
  mock.pageCap = 3;
  logs.length = 0;
});
afterEach(async () => {
  await rm(publicDir, { recursive: true, force: true });
  // Every test also proves the loader only made requests Immich's spec allows.
  assert.deepEqual(mock.violations, []);
});

describe('the mock catches requests the real Immich API would not accept', () => {
  const post = (body: unknown) =>
    fetch(`${mock.url}/api/search/metadata`, {
      method: 'POST',
      headers: { 'x-api-key': mock.apiKey, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const take = () => mock.violations.splice(0);

  test('deprecated fields (the pre-3.2 search API)', async () => {
    await post({ albumIds: [album.id], page: 1, order: 'asc', withExif: true });
    const v = take().join('\n');
    for (const f of ['albumIds', 'page', 'order']) assert.match(v, new RegExp(`deprecated field "${f}"`));
  });

  test('invalid enum values', async () => {
    await post({ filter: { albumIds: { any: [album.id] } }, orderBy: { field: 'takenAt', direction: 'asc' } });
    assert.match(take().join('\n'), /orderBy\.field: Invalid option/);
  });

  test('unknown fields and endpoints', async () => {
    await post({ filter: { albumIds: { any: [album.id] }, bogus: true } });
    await fetch(`${mock.url}/api/albums/${album.id}/assets`, { headers: { 'x-api-key': mock.apiKey } });
    await fetch(`${mock.url}/api/assets/${album.photos[0].id}/thumbnail?size=huge&extra=1`, { headers: { 'x-api-key': mock.apiKey } });
    const v = take().join('\n');
    assert.match(v, /filter: Unrecognized key: "bogus"/);
    assert.match(v, /GET \/api\/albums\/[^:]+\/assets: not an endpoint/);
    assert.match(v, /unknown query parameter "extra"/);
    assert.match(v, /"size"=huge \(value\): Invalid option/);
  });
});

describe('buildGallery against a spec-checked Immich', () => {
  test('requests match the Immich API spec (no unknown or deprecated fields)', async () => {
    await buildGallery(ctx(), env(), 'trip', config(album.id));
    assert.deepEqual(mock.violations, []);
    // Only the three endpoints the docs say the key needs permissions for.
    const endpoints = new Set(mock.requests.map((r) => r.split('?')[0].replace(/[0-9a-f-]{36}/g, ':id')));
    assert.deepEqual([...endpoints].sort(), ['GET /api/albums/:id', 'GET /api/assets/:id/thumbnail', 'POST /api/search/metadata']);
  });

  test('follows the search cursor across pages and keeps Immich order', async () => {
    mock.pageCap = 2;
    const { photos } = await buildGallery(ctx(), env(), 'trip', config(album.id));
    assert.ok(mock.requests.filter((r) => r.includes('search/metadata')).length >= 3, 'expected several pages');
    // 7 assets − 1 video − 1 trashed = 5 photos, oldest first.
    assert.equal(photos.length, 5);
    assert.deepEqual(
      photos.map((p) => p.alt),
      ['Test Trip, photo 1 of 5', 'Test Trip, photo 2 of 5', 'Third, with a caption', 'Test Trip, photo 4 of 5', 'Test Trip, photo 5 of 5'],
    );
    const desc = await buildGallery(ctx(), env(), 'trip', config(album.id, { order: 'desc' }));
    assert.deepEqual(desc.photos.map((p) => p.key), photos.map((p) => p.key).reverse());
    assert.deepEqual(mock.violations, []);
  });

  test('a missing album fails instead of producing an empty gallery', async () => {
    await assert.rejects(buildGallery(ctx(), env(), 'trip', config(randomUUID())), /HTTP 400/);
  });

  test('a wrong API key fails', async () => {
    await assert.rejects(buildGallery(ctx(), { ...env(), apiKey: 'nope' }, 'trip', config(album.id)), /HTTP 401/);
  });

  test('output images carry no metadata and file names reveal no asset IDs', async () => {
    const { photos } = await buildGallery(ctx(), env(), 'trip', config(album.id));
    const files = await readdir(outDir('trip'));
    assert.equal(files.filter((f) => f.endsWith('.webp')).length, 5 * 3);
    for (const f of files) {
      assert.ok(!album.photos.some((p) => f.includes(p.id)), `${f} contains an asset ID`);
      if (!f.endsWith('.webp')) continue;
      const meta = await sharp(path.join(outDir('trip'), f)).metadata();
      assert.equal(meta.exif, undefined, `${f} has EXIF`);
      assert.equal(meta.xmp, undefined, `${f} has XMP`);
      assert.equal(meta.iptc, undefined, `${f} has IPTC`);
    }
    const json = JSON.stringify(photos);
    for (const p of album.photos) assert.ok(!json.includes(p.id), 'page data contains an asset ID');
  });

  test('sizes: srcset never claims more pixels than the image has', async () => {
    const { photos } = await buildGallery(ctx(), env(), 'trip', config(album.id));
    const [landscape, portrait, , small] = photos;
    assert.deepEqual([landscape.width, landscape.height], [1440, 960]);
    assert.deepEqual([portrait.width, portrait.height], [960, 1440]);
    assert.deepEqual([small.width, small.height], [400, 300]);
    assert.match(small.srcset, /^\S+-480\.webp 400w$/);
    assert.equal((await sharp(path.join(publicDir, small.src)).metadata()).width, 400);
    assert.equal(landscape.srcset.split(', ').length, 3);
  });

  test('EXIF exposure follows frontmatter, with per-photo overrides', async () => {
    const [first, second] = [...album.photos].sort((a, b) => a.localDateTime.localeCompare(b.localDateTime));
    const none = await buildGallery(ctx(), env(), 'trip', config(album.id));
    assert.deepEqual(none.photos[0].camera, []);
    assert.equal(none.photos[0].location, undefined);
    assert.equal(none.photos[0].takenAt, undefined);

    const some = await buildGallery(
      ctx(),
      env(),
      'trip',
      config(album.id, {
        exif: { camera: ['camera', 'lens', 'focalLength', 'aperture', 'shutter', 'iso'], location: 'coarse', date: true },
        overrides: { [second.id]: { location: 'country', alt: 'Custom alt' } },
      }),
    );
    const [a, b] = some.photos;
    assert.deepEqual(a.camera, ['FUJIFILM GFX100RF', 'GF 35mm', '35mm', 'ƒ/4', '1/250s', 'ISO 400']);
    assert.deepEqual(a.location, { label: 'Pittsburgh, Pennsylvania, United States of America', lat: 40.44, lon: -79.98 });
    assert.equal(a.takenAt, `${first.localDateTime}.000Z`);
    assert.deepEqual(b.location, { label: 'United States of America' });
    assert.equal(b.alt, 'Custom alt');

    for (const [level, label] of [
      ['country', 'United States of America'],
      ['region', 'Pennsylvania, United States of America'],
      ['city', 'Pittsburgh, Pennsylvania, United States of America'],
    ] as const) {
      const r = await buildGallery(ctx(), env(), 'trip', config(album.id, { exif: { camera: [], location: level, date: false } }));
      assert.deepEqual(r.photos[0].location, { label });
    }
  });

  test('film stock comes from Immich tags, and is only fetched when shown', async () => {
    const sorted = [...album.photos].sort((a, b) => a.localDateTime.localeCompare(b.localDateTime));
    sorted[0].tags = ['Travel', 'Film stock: Kodak Tri-X 400'];
    sorted[1].tags = ['Film stock/CineStill BwXX']; // nested tag
    await buildGallery(ctx(), env(), 'trip', config(album.id, { exif: { camera: ['camera', 'lens'], location: 'none', date: false } }));
    assert.ok(!mock.requests.some((r) => /^GET \/api\/assets\/[^/]+$/.test(r.split('?')[0])), 'fetched assets though film is not shown');

    const r = await buildGallery(ctx(), env(), 'trip', config(album.id, { exif: { camera: ['camera', 'film'], location: 'none', date: false } }));
    assert.deepEqual(r.photos[0].camera, ['FUJIFILM GFX100RF', 'Kodak Tri-X 400']);
    assert.deepEqual(r.photos[1].camera, ['FUJIFILM GFX100RF', 'CineStill BwXX']);
    assert.deepEqual(r.photos[3].camera, ['FUJIFILM GFX100RF'], 'no film tag, nothing shown');
  });

  test('filmStockFrom', () => {
    for (const [value, film] of [
      ['Film stock: Kodak Portra 400', 'Kodak Portra 400'],
      ['film stock:Ilford HP5', 'Ilford HP5'],
      ['Film: Fuji C200', 'Fuji C200'],
      ['Film Stock/Kodak Gold 200', 'Kodak Gold 200'],
      ['Filmmaking', undefined],
      ['Travel', undefined],
    ] as const) {
      assert.equal(filmStockFrom([{ value }]), film, value);
    }
    assert.equal(filmStockFrom(undefined), undefined);
  });

  test('title, description and date default to the Immich album; frontmatter overrides', async () => {
    album.description = '  Ten days in March.  ';
    const fromImmich = await buildGallery(ctx(), env(), 'trip', config(album.id, { title: undefined }));
    assert.equal(fromImmich.title, 'Test album');
    assert.equal(fromImmich.description, 'Ten days in March.');
    assert.equal(fromImmich.date.toISOString(), '2024-06-01T10:00:00.000Z'); // earliest photo
    assert.equal(fromImmich.photos[0].alt, 'Test album, photo 1 of 5');

    const date = new Date('2023-01-02');
    const own = await buildGallery(ctx(), env(), 'trip', config(album.id, { title: 'Mine', description: 'My words', date }));
    assert.deepEqual([own.title, own.description, own.date], ['Mine', 'My words', date]);

    album.description = '';
    assert.equal((await buildGallery(ctx(), env(), 'trip', config(album.id))).description, undefined);
    album.description = null; // Immich v4+ may send null instead of ''
    assert.equal((await buildGallery(ctx(), env(), 'trip', config(album.id))).description, undefined);
  });

  test('hidden photos and cover', async () => {
    const [first, second, third, fourth] = [...album.photos].sort((a, b) => a.localDateTime.localeCompare(b.localDateTime));
    album.thumbnailId = fourth.id; // the album's cover in Immich

    // Frontmatter cover wins over the album's cover.
    const r = await buildGallery(
      ctx(),
      env(),
      'trip',
      config(album.id, { cover: third.id, overrides: { [first.id]: { hide: true } } }),
    );
    assert.equal(r.photos.length, 4);
    assert.equal(r.coverKey, r.photos[1].key); // third, now second after hiding the first
    assert.ok(!mock.downloads.includes(first.id), 'hidden photo was downloaded');

    // No frontmatter cover: the album's cover in Immich.
    const fromAlbum = await buildGallery(ctx(), env(), 'trip', config(album.id));
    assert.equal(fromAlbum.coverKey, fromAlbum.photos[3].key);

    // Frontmatter cover hidden: warn, then fall back to the album's cover.
    const hidden = await buildGallery(ctx(), env(), 'trip', config(album.id, { cover: second.id, overrides: { [second.id]: { hide: true } } }));
    assert.equal(hidden.coverKey, hidden.photos[2].key);
    assert.ok(logs.some((l) => l.startsWith('warn') && l.includes('cover')));

    // Album cover hidden or unset too: no coverKey, so pages use the first photo.
    album.thumbnailId = null;
    const none = await buildGallery(ctx(), env(), 'trip', config(album.id));
    assert.equal(none.coverKey, undefined);
  });

  test('cached renditions are reused; edited or removed photos are refreshed', async () => {
    const one = await buildGallery(ctx(), env(), 'trip', config(album.id));
    assert.equal(mock.downloads.length, 5);

    mock.downloads.length = 0;
    const two = await buildGallery(ctx(), env(), 'trip', config(album.id));
    assert.equal(mock.downloads.length, 0, 'second build re-downloaded photos');
    assert.deepEqual(two.photos, one.photos);

    // Edit one photo in Immich (updatedAt changes) and remove another.
    const sorted = [...album.photos].sort((a, b) => a.localDateTime.localeCompare(b.localDateTime));
    sorted[0].updatedAt = '2025-01-01T00:00:00.000Z';
    album.photos = album.photos.filter((p) => p !== sorted[1]);
    const three = await buildGallery(ctx(), env(), 'trip', config(album.id));
    assert.deepEqual(mock.downloads, [sorted[0].id]);
    assert.notEqual(three.photos[0].key, one.photos[0].key);
    const files = await readdir(outDir('trip'));
    assert.equal(files.length, 4 * 4, 'stale renditions were not pruned'); // 3 widths + .json each
    assert.ok(!files.some((f) => f.startsWith(one.photos[0].key) || f.startsWith(one.photos[1].key)));
  });

  test('warns when search finds a different number of items than the album has', async () => {
    album.photos[0].visibility = 'hidden'; // e.g. a live photo's motion part
    await buildGallery(ctx(), env(), 'trip', config(album.id));
    assert.ok(logs.some((l) => l.startsWith('warn') && l.includes('album has 6 items but search returned 5')));
  });
});
