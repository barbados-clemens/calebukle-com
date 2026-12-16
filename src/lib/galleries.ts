import { getCollection, type CollectionEntry } from 'astro:content';

/** A gallery the loader has filled in from Immich: title and date are always set. */
export type Gallery = CollectionEntry<'galleries'> & {
  data: CollectionEntry<'galleries'>['data'] & { title: string; date: Date };
};

export async function getPublishedGalleries(): Promise<Gallery[]> {
  const all = await getCollection('galleries');
  return all
    .filter((g): g is Gallery => !g.data.draft && g.data.photos.length > 0 && !!g.data.title && !!g.data.date)
    .sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf());
}

export function coverOf(g: Gallery) {
  return g.data.photos.find((p) => p.key === g.data.coverKey) ?? g.data.photos[0];
}
