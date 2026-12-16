// Sätteri hast plugin: gives h2–h6 an id and appends a "#" self-link,
// matching what rehype-slug + rehype-autolink-headings used to output.
import GithubSlugger from 'github-slugger';

export function headingLinks() {
  // Factory form: Sätteri calls this once per document, so slugs (and their
  // de-duplication suffixes) start fresh for every page.
  return () => {
    const slugger = new GithubSlugger();
    return {
      name: 'heading-links',
      element: {
        filter: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
        visit(node, ctx) {
          const id = typeof node.properties?.id === 'string' ? node.properties.id : slugger.slug(ctx.textContent(node));
          // Setting the id here means Astro's own heading-ids step keeps it.
          ctx.setProperty(node, 'id', id);
          if (node.tagName === 'h1') return;
          ctx.appendChild(node, {
            type: 'element',
            tagName: 'a',
            properties: { href: `#${id}`, className: ['heading-link'], ariaLabel: 'Link to this section' },
            children: [{ type: 'text', value: ' #' }],
          });
        },
      },
    };
  };
}
