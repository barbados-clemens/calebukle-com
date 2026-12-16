# calebukle.com

Personal site, built with [Astro](https://astro.build) and hosted on Cloudflare Pages.

## Photo galleries

Galleries are built from [Immich](https://immich.app) albums when the site builds.
Each gallery is one small file in `src/content/galleries/`. No photos are committed.

### Add a gallery

**[➕ New gallery](https://github.com/barbados-clemens/calebukle-com/actions/workflows/new-gallery.yml)**:
open the link, click **Run workflow**, and paste the album's URL from Immich.
The URL name is made from the album name ("Iceland 2026" → `/gallery/iceland-2026`), or type your own.
It's fixed when the gallery is created, so renaming the album later won't break links.
The workflow opens a pull request with the new file. Check the Cloudflare preview on that PR, then merge it to publish.

The gallery takes its title, description, date and cover from the album in Immich.
Change them there, then rebuild. To override one for the site, add `title:`,
`description:`, `date:` or `cover:` to the gallery file.
See [`_example.md`](src/content/galleries/_example.md) for every option.

From a terminal, the same command works:

```sh
IMMICH_URL=… IMMICH_API_KEY=… node scripts/new-gallery.mjs --album <album URL or ID> [--slug iceland-2026] [--camera basic|full|none] [--location none|country|region|city|coarse] [--draft]
```

### Immich setup

Builds need `IMMICH_URL` and `IMMICH_API_KEY`, set for both Production and Preview in Cloudflare Pages.
The API key needs `album.read`, `asset.read` and `asset.view`.

The New gallery workflow reads the album name with `IMMICH_URL` (a repo variable or secret) and the
secret `IMMICH_API_KEY` (Settings → Secrets and variables → Actions). Use a separate key with only `album.read`.
Photo descriptions in Immich become captions. A tag like `Film stock: Kodak Tri-X 400` sets the film stock.

## Commands

| Command                                 | Action                                                  |
| :-------------------------------------- | :------------------------------------------------------ |
| `pnpm install`                          | Install dependencies                                    |
| `pnpm dev`                              | Start the dev server at `localhost:4321`                |
| `pnpm build`                            | Build the site to `./dist/`                             |
| `pnpm test`                             | Run the tests (Immich is mocked; no credentials needed) |
| `pnpm update-immich-spec <tag>`         | Refresh the Immich API spec the tests check against     |
