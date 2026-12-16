#!/usr/bin/env node
// Saves the parts of Immich's OpenAPI spec that the gallery loader uses, so the
// tests can check our requests (and the mock's responses) against the real API.
//
//   node scripts/update-immich-spec.mjs v3.4.2
//
// Run it when you upgrade Immich, then `pnpm test`. A failing test means the
// API the loader relies on changed (or a field it sends became deprecated).
import { writeFile } from 'node:fs/promises';

/** Endpoints the loader calls: keep in sync with src/lib/immich-gallery-loader.ts. */
const USED = [
  ['get', '/albums/{id}'],
  ['post', '/search/metadata'],
  ['get', '/assets/{id}'],
  ['get', '/assets/{id}/thumbnail'],
];

const version = process.argv[2];
if (!/^v\d+\.\d+\.\d+$/.test(version ?? '')) {
  console.error('Usage: node scripts/update-immich-spec.mjs v3.4.2');
  process.exit(1);
}

const url = `https://raw.githubusercontent.com/immich-app/immich/${version}/open-api/immich-openapi-specs.json`;
const res = await fetch(url);
if (!res.ok) throw new Error(`GET ${url} → ${res.status}`);
const spec = await res.json();

const paths = {};
const wanted = new Set();
const collectRefs = (node) => {
  if (Array.isArray(node)) return node.forEach(collectRefs);
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === '$ref' && typeof v === 'string') {
        const name = v.split('/').pop();
        if (!wanted.has(name)) {
          wanted.add(name);
          collectRefs(spec.components.schemas[name]);
        }
      } else collectRefs(v);
    }
  }
};
for (const [method, p] of USED) {
  const op = spec.paths[p]?.[method];
  if (!op) throw new Error(`${method.toUpperCase()} ${p} is not in Immich ${version}'s API`);
  (paths[p] ??= {})[method] = op;
  collectRefs(op);
}

const schemas = Object.fromEntries([...wanted].sort().map((n) => [n, spec.components.schemas[n]]));
const out = { openapi: spec.openapi, info: spec.info, paths, components: { schemas } };
const file = new URL('../test/fixtures/immich-openapi.json', import.meta.url);
await writeFile(file, JSON.stringify(out, null, 2) + '\n');
console.log(`Saved Immich ${spec.info.version}: ${USED.length} endpoints, ${wanted.size} schemas → test/fixtures/immich-openapi.json`);
