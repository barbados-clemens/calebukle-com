import { test } from 'node:test';
import assert from 'node:assert/strict';
import { galleryFile } from '../scripts/new-gallery.mjs';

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
