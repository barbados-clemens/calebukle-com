// @ts-check
import { defineConfig } from 'astro/config';
import expressiveCode from 'astro-expressive-code';
import { pluginLineNumbers } from '@expressive-code/plugin-line-numbers';
import sitemap from '@astrojs/sitemap';
import { satteri } from '@astrojs/markdown-satteri';
import { headingLinks } from './src/lib/heading-links.mjs';

// https://astro.build/config
export default defineConfig({
  site: 'https://calebukle.com', // Update with your actual domain
  markdown: {
    // Astro's default Markdown processor (Sätteri) plus a small plugin for
    // heading anchors; see src/lib/heading-links.mjs.
    processor: satteri({ hastPlugins: [headingLinks()] }),
  },
  integrations: [
    expressiveCode({
      themes: ['light-plus'],
      plugins: [pluginLineNumbers()],
      defaultProps: {
        showLineNumbers: true,
      },
      styleOverrides: {
        borderRadius: '0',
        borderWidth: '2px',
      },
      frames: {
        showCopyToClipboardButton: false,
      },
    }),
    sitemap(),
  ],
});
