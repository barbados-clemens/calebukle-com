---
# Files starting with "_" are ignored. Copy this to e.g. iceland-2026.md;
# the file name becomes the URL: /gallery/iceland-2026
# Easiest: use the "New gallery" workflow (see README); it writes this for you.
# Optional: title, description and date default to the Immich album's name,
# description and start date. Set them here only to override.
# title: Iceland 2026
# description: Ring road, ten days in March.
# date: 2026-03-20
# From the Immich album URL: https://immich.example.com/albums/<albumId>
albumId: 00000000-0000-0000-0000-000000000000
# cover: <asset id>        # optional; defaults to the album's cover in Immich
# order: asc               # asc (oldest first) or desc
# draft: true              # skip fetching and hide from the site

# What to SHOW under each photo. Image files are always stripped of all EXIF.
exif:
  # film: from an Immich tag like "Film stock: Kodak Tri-X 400" (shown when present)
  camera: [camera, lens, film, focalLength, aperture, shutter, iso]
  location: city   # none | country | region | city | coarse (~1 km coords)
  date: true

# Per-photo tweaks, keyed by Immich asset ID (from the photo's URL in Immich).
overrides:
  # 11111111-1111-1111-1111-111111111111: { location: none }   # e.g. the rental
  # 22222222-2222-2222-2222-222222222222: { hide: true }
  # 33333333-3333-3333-3333-333333333333: { alt: "Black sand beach at Vík" }
---

Optional intro text, rendered above the photos. Photo captions come from the
description field in Immich.
