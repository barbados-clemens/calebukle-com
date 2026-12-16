import { getCollection, type CollectionEntry } from 'astro:content';

export type Gallery = CollectionEntry<'galleries'>;

export async function getPublishedGalleries(): Promise<Gallery[]> {
  const all = await getCollection('galleries');
  return all
    .filter((g) => !g.data.draft && g.data.photos.length > 0)
    .sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf());
}

export function coverOf(g: Gallery) {
  return g.data.photos.find((p) => p.key === g.data.coverKey) ?? g.data.photos[0];
}
