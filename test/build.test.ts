/**
 * End-to-end: runs a real `astro build` of this site against the mock Immich,
 * so the content loader, schema and pages are covered, not just buildGallery.
 * The site is copied to a temp dir (sharing node_modules) so builds here never
 * touch the working tree's public/_gallery or Astro's cache.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMockImmich, type Mock, type MockAlbum } from './immich-mock.ts';

const repo = fileURLToPath(new URL('..', import.meta.url));
let site: string;
let mock: Mock;
let album: MockAlbum;
let minimal: MockAlbum;

function build(env: Record<string, string | undefined>, command = 'build') {
  return new Promise<{ code: number | null; output: string }>((resolve) => {
    const base = { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' };
    delete base.IMMICH_URL;
    delete base.IMMICH_API_KEY;
    const child = spawn(process.execPath, [path.join(repo, 'node_modules/astro/bin/astro.mjs'), command], {
      cwd: site,
      env: { ...base, ...env },
    });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('close', (code) => resolve({ code, output }));
  });
}

const immichEnv = () => ({ IMMICH_URL: mock.url, IMMICH_API_KEY: mock.apiKey });

before(async () => {
  album = {
    id: randomUUID(),
    albumName: 'E2E album',
    photos: Array.from({ length: 5 }, (_, i) => ({
      id: randomUUID(),
      localDateTime: `2024-06-0${i + 1}T10:00:00`,
      width: 3000,
      height: 2000,
      exif: { latitude: 40.441234, longitude: -79.982345, city: 'Pittsburgh', country: 'United States of America', model: 'GFX100RF' },
    })),
  };
  minimal = {
    id: randomUUID(),
    albumName: 'Minimal Album',
    description: 'Described in Immich.',
    photos: [1, 2].map((i) => ({ id: randomUUID(), localDateTime: `2025-03-0${i}T10:00:00`, width: 2000, height: 3000 })),
  };
  mock = await startMockImmich([album, minimal]);

  site = await mkdtemp(path.join(tmpdir(), 'site-e2e-'));
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: repo, encoding: 'utf8' }).split('\0').filter(Boolean);
  for (const f of files) {
    if (f.startsWith('src/content/galleries/') && !path.basename(f).startsWith('_')) continue;
    if (existsSync(path.join(repo, f))) await cp(path.join(repo, f), path.join(site, f));
  }
  // Share installed packages, but keep Astro's cache (node_modules/.astro) per copy.
  await mkdir(path.join(site, 'node_modules'));
  for (const entry of await readdir(path.join(repo, 'node_modules'))) {
    if (entry === '.astro' || entry === '.vite') continue;
    await symlink(path.join(repo, 'node_modules', entry), path.join(site, 'node_modules', entry));
  }
  await writeFile(
    path.join(site, 'src/content/galleries/e2e-trip.md'),
    `---\ntitle: E2E Trip\ndate: 2024-06-01\nalbumId: ${album.id}\nexif:\n  camera: [camera]\n  location: city\n---\n\nIntro text.\n`,
  );
  // A gallery made the way the "New gallery" workflow makes one: only the album
  // URL, with the URL name made from the album name ("Minimal Album").
  // Async: the mock Immich runs in this process, so a sync call would deadlock.
  await promisify(execFile)(process.execPath, [
    path.join(repo, 'scripts/new-gallery.mjs'),
    '--album', `https://photos.example.com/albums/${minimal.id}`,
    '--dir', path.join(site, 'src/content/galleries'),
  ], { env: { ...process.env, IMMICH_URL: mock.url, IMMICH_API_KEY: mock.apiKey } });
});

after(async () => {
  await mock.close();
  await rm(site, { recursive: true, force: true });
});

// One sequence, in order, sharing the site copy and its Astro cache.
test('builds: failures stop the build, and a later build still gets the photos', { timeout: 300_000 }, async (t) => {
  await t.test('without Immich credentials the production build fails', async () => {
    const res = await build({});
    assert.notEqual(res.code, 0);
    assert.match(res.output, /IMMICH_URL and IMMICH_API_KEY not set/);
  });

  await t.test('the error names the missing variable and near-miss names', async () => {
    const res = await build({ IMMICH_URL: mock.url, IMMICH_APIKEY: 'typo' });
    assert.notEqual(res.code, 0);
    assert.match(res.output, /IMMICH_API_KEY not set in this build's environment/);
    assert.match(res.output, /Similar variables that are set: IMMICH_APIKEY\./);
    assert.ok(!res.output.includes('typo'), 'printed a variable value');
  });

  await t.test('if Immich errors the production build fails', async () => {
    const res = await build({ ...immichEnv(), IMMICH_API_KEY: 'wrong' });
    assert.notEqual(res.code, 0);
    assert.match(res.output, /HTTP 401/);
  });

  const check = async () => {
    const html = await readFile(path.join(site, 'dist/gallery/e2e-trip/index.html'), 'utf8');
    assert.equal(html.match(/<img[^>]+srcset="\/_gallery\/e2e-trip\//g)?.length, 5, 'gallery page should show 5 photos');
    assert.ok(html.includes('Pittsburgh, United States of America'), 'location label missing');
    assert.ok(html.includes('GFX100RF'), 'camera missing');
    assert.ok(html.includes('Intro text.'), 'markdown body missing');
    for (const p of album.photos) assert.ok(!html.includes(p.id), 'asset ID in HTML');
    assert.ok(!html.includes('40.44'), 'coordinates in HTML though location is "city"');
    const index = await readFile(path.join(site, 'dist/gallery/index.html'), 'utf8');
    assert.ok(index.includes('href="/gallery/e2e-trip"'), 'gallery index does not link the album');
    const webp = (await readdir(path.join(site, 'dist/_gallery/e2e-trip'))).filter((f) => f.endsWith('.webp'));
    assert.equal(webp.length, 15);

    // The albumId-only gallery takes its title, description and date from Immich.
    const min = await readFile(path.join(site, 'dist/gallery/minimal-album/index.html'), 'utf8');
    assert.ok(min.includes('<title>Minimal Album | Gallery | Caleb Ukle</title>'), 'title not from Immich');
    assert.ok(min.includes('Described in Immich.'), 'description not from Immich');
    assert.ok(min.includes('datetime="2025-03-01T10:00:00.000Z"'), 'date not from Immich');
    assert.ok(index.includes('href="/gallery/minimal-album"'));
    // Newest first.
    assert.ok(index.indexOf('/gallery/minimal-album') < index.indexOf('/gallery/e2e-trip'), 'galleries not sorted by date');
  };

  // Dev/sync without credentials only warns, and caches the entry with no
  // photos. The next build's glob loader sees the markdown unchanged and
  // skips it, which once shipped an empty gallery.
  await t.test('a dev sync without credentials only warns', async () => {
    const res = await build({ NODE_ENV: 'development' }, 'sync');
    assert.equal(res.code, 0, res.output);
    assert.match(res.output, /galleries will have no photos/);
  });

  await t.test('the next good build renders the gallery', async () => {
    const res = await build(immichEnv());
    assert.equal(res.code, 0, res.output);
    assert.equal(mock.downloads.length, 7);
    await check();
  });

  await t.test('a rebuild reuses downloaded photos but re-checks the album', async () => {
    mock.downloads.length = 0;
    mock.requests.length = 0;
    const res = await build(immichEnv());
    assert.equal(res.code, 0, res.output);
    assert.equal(mock.downloads.length, 0);
    assert.ok(mock.requests.some((r) => r.includes('/search/metadata')), 'album was not re-checked in Immich');
    await check();
  });

  assert.deepEqual(mock.violations, []);
});
