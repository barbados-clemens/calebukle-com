import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { galleryFile, resolveSlug, slugify } from '../scripts/new-gallery.mjs';
import { startMockImmich } from './immich-mock.ts';

const id = '149c877c-0799-40bf-a5f1-f6984b72e26d';

test('accepts an Immich album URL or a bare ID', () => {
  for (const album of [
    `https://photos.example.com/albums/${id}`,
    `https://photos.example.com/albums/${id}?assetId=00000000-0000-0000-0000-000000000000`,
    id.toUpperCase(),
    `  ${id}  `,
  ]) {
    assert.equal(galleryFile({ album, slug: 'trip' }).albumId, id, album);
  }
});

test('writes a minimal file with the chosen options', () => {
  const { fileName, contents } = galleryFile({ album: id, slug: 'Iceland-2026', camera: 'full', location: 'city', draft: true });
  assert.equal(fileName, 'iceland-2026.md');
  assert.match(contents, new RegExp(`^albumId: ${id}$`, 'm'));
  assert.match(contents, /^draft: true$/m);
  assert.match(contents, /^ {2}camera: \[camera, lens, film, focalLength, aperture, shutter, iso\]$/m);
  assert.match(contents, /^ {2}location: city$/m);
  assert.doesNotMatch(contents, /^title:/m, 'title should come from Immich');

  const defaults = galleryFile({ album: id, slug: 'trip' }).contents;
  assert.match(defaults, /camera: \[camera, lens, film\]/);
  assert.match(defaults, /location: none/);
  assert.doesNotMatch(defaults, /draft/);
});

test('rejects bad input with a readable message', () => {
  assert.throws(() => galleryFile({ album: 'https://photos.example.com/albums/', slug: 'trip' }), /No Immich album ID/);
  for (const slug of ['', 'two words', 'trip/../x', '-trip', 'trip_1']) {
    assert.throws(() => galleryFile({ album: id, slug }), /URL name/, slug);
  }
  assert.throws(() => galleryFile({ album: id, slug: 'trip', camera: 'some' }), /camera must be one of/);
  assert.throws(() => galleryFile({ album: id, slug: 'trip', location: 'street' }), /location must be one of/);
});

test('slugify makes URL names from album names', () => {
  for (const [name, slug] of [
    ['Learning film', 'learning-film'],
    ['Iceland 2026', 'iceland-2026'],
    ["Café & Bars: Lisbon '25!", 'cafe-bars-lisbon-25'],
    ["Caleb's  birthday", 'calebs-birthday'],
    ['  --Ring road--  ', 'ring-road'],
    ['🎞️', ''],
    ['a'.repeat(59) + ' b', 'a'.repeat(59)],
  ]) {
    assert.equal(slugify(name), slug, name);
  }
});

test('without a URL name, it is made from the album name in Immich', async () => {
  const album = { id: randomUUID(), albumName: 'Road Trip: Utah 2025', photos: [] };
  const mock = await startMockImmich([album]);
  try {
    const env = { IMMICH_URL: mock.url + '/', IMMICH_API_KEY: mock.apiKey };
    const input = { album: `${mock.url}/albums/${album.id}` };
    assert.equal(await resolveSlug(input, env), 'road-trip-utah-2025');
    assert.equal(await resolveSlug({ ...input, slug: 'utah' }, {}), 'utah', 'a given URL name needs no Immich');
    assert.deepEqual(mock.violations, []);

    await assert.rejects(resolveSlug(input, { ...env, IMMICH_API_KEY: 'wrong' }), /401.*album\.read/);
    await assert.rejects(resolveSlug({ album: randomUUID() }, env), /album ID right/);
    await assert.rejects(resolveSlug(input, {}), /--slug.*IMMICH_URL/);
    album.albumName = '🎞️';
    await assert.rejects(resolveSlug(input, env), /Couldn't make a URL name/);
  } finally {
    await mock.close();
  }
});
