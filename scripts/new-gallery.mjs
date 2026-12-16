#!/usr/bin/env node
// Creates src/content/galleries/<slug>.md for an Immich album. Used by the
// "New gallery" GitHub Actions workflow; also runnable locally:
//
//   node scripts/new-gallery.mjs --album <Immich album URL or ID> --slug iceland-2026 \
//     [--camera none|basic|full] [--location none|country|region|city|coarse] [--draft]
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

/** Validates the inputs and returns the gallery file's name and contents. */
export function galleryFile({ album, slug, camera = 'basic', location = 'none', draft = false }) {
  // Accept a full album URL (…/albums/<id>, possibly with ?query) or a bare ID.
  const albumId = String(album ?? '').match(UUID)?.[0]?.toLowerCase();
  if (!albumId) throw new Error(`No Immich album ID found in "${album}". Paste the album's URL or ID.`);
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
  const { fileName, contents } = galleryFile(values);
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
