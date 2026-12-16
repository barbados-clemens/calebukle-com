import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';
import { immichGalleryLoader } from './lib/immich-gallery-loader';

const blog = defineCollection({
  loader: glob({
    pattern: '**/*.md',
    base: './src/content/blog',
  }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    publish_date: z.coerce.date(),
    author: z.string().optional(),
    img: z.string().optional(),
    tags: z.array(z.string()).optional(),
    draft: z.boolean().optional().default(false),
  }),
});

const locationLevel = z.enum(['none', 'country', 'region', 'city', 'coarse']);

const galleries = defineCollection({
  loader: immichGalleryLoader({ base: './src/content/galleries' }),
  schema: z.object({
    /** Optional: default to the Immich album's name, description and start date. */
    title: z.string().optional(),
    description: z.string().optional(),
    date: z.coerce.date().optional(),
    /** Immich album ID (from the album URL), not its name. */
    albumId: z.uuid(),
    /** Immich asset ID to use as the cover; defaults to the album's cover in Immich, then the first photo. */
    cover: z.uuid().optional(),
    draft: z.boolean().default(false),
    order: z.enum(['asc', 'desc']).default('asc'),
    /** What metadata to show under photos. Image files never contain EXIF. */
    exif: z
      .object({
        camera: z
          .array(z.enum(['camera', 'lens', 'film', 'focalLength', 'aperture', 'shutter', 'iso']))
          .default([]),
        location: locationLevel.default('none'),
        date: z.boolean().default(true),
      })
      // Zod 4: .default() skips parsing (inner defaults wouldn't apply); .prefault() parses.
      .prefault({}),
    /** Per-photo tweaks, keyed by Immich asset ID. */
    overrides: z
      .record(
        z.uuid(),
        z.object({
          hide: z.boolean().optional(),
          alt: z.string().optional(),
          location: locationLevel.optional(),
        }),
      )
      .default({}),
    /** Filled in by the loader at build time. */
    coverKey: z.string().optional(),
    photos: z
      .array(
        z.object({
          key: z.string(),
          alt: z.string(),
          caption: z.string().optional(),
          width: z.number(),
          height: z.number(),
          src: z.string(),
          srcset: z.string(),
          takenAt: z.string().optional(),
          camera: z.array(z.string()),
          location: z
            .object({ label: z.string().optional(), lat: z.number().optional(), lon: z.number().optional() })
            .optional(),
        }),
      )
      .default([]),
  }),
});

export const collections = { blog, galleries };
