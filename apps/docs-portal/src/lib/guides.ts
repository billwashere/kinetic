import { marked } from 'marked';
import { renderMermaidSVG } from 'beautiful-mermaid';
import type { GuideItem } from './knowledge';

export const CATEGORY_LABELS: Record<string, string> = {
  'business-process': 'Business processes',
  'role-tasks': 'Tasks by role',
  configuration: 'Configuration',
  troubleshooting: 'Troubleshooting',
  release: 'Release notes',
};
const CATEGORY_ORDER = Object.keys(CATEGORY_LABELS);

export const DOC_TYPE_LABELS: Record<string, string> = {
  tutorial: 'Tutorial',
  'how-to': 'How-to',
  explanation: 'Explanation',
  reference: 'Reference',
};

/** GitHub-style heading slug, so the `#anchor` links authored in the guides resolve. */
export function headingSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s/g, '-');
}

/** First declared category; guides with none are grouped by their document type instead of a vague "Other". */
export function primaryCategory(g: GuideItem): string {
  return g.categories[0] ?? `type:${g.docType}`;
}

const TYPE_GROUP_LABELS: Record<string, string> = {
  tutorial: 'Tutorials',
  'how-to': 'More how-to guides',
  explanation: 'Explanations',
  reference: 'Reference',
};

export function categoryLabel(c: string): string {
  if (c.startsWith('type:')) return TYPE_GROUP_LABELS[c.slice(5)] ?? 'More guides';
  return CATEGORY_LABELS[c] ?? 'More guides';
}

/** Guides grouped by first category, in a fixed category order, titles sorted within. */
export function groupGuides(guides: GuideItem[]): { category: string; label: string; guides: GuideItem[] }[] {
  const map = new Map<string, GuideItem[]>();
  for (const g of guides) {
    const c = primaryCategory(g);
    map.set(c, [...(map.get(c) ?? []), g]);
  }
  const rank = (c: string) => (CATEGORY_ORDER.includes(c) ? CATEGORY_ORDER.indexOf(c) : 99 + c.length);
  return [...map.entries()]
    .sort((a, b) => rank(a[0]) - rank(b[0]))
    .map(([category, gs]) => ({ category, label: categoryLabel(category), guides: gs }));
}

/** `> [!KIND]` blocks and the interface string that labels each. Keep in step with `CALLOUT_KINDS` in the engine. */
export const CALLOUTS = { NOTE: 'note', IMPORTANT: 'important', WARNING: 'warning', RESULT: 'expectedResult' } as const;
export type CalloutLabels = Record<(typeof CALLOUTS)[keyof typeof CALLOUTS], string>;

const escapeHtml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** "Watch this task" links to the videos of one guide section. */
export function watchHtml(links: { title: string; url: string; length: string | null }[], label: string): string {
  return links
    .map(
      (l) =>
        `<p class="k-watch not-prose"><a href="${escapeHtml(l.url)}"><span aria-hidden="true">▶</span> ${escapeHtml(label)}: ${escapeHtml(l.title)}${l.length ? ` <span class="k-watch-length">(${l.length})</span>` : ''}</a></p>\n`,
    )
    .join('');
}

/** One line of frontmatter Markdown (bold, code) as HTML. */
export const inline = (md: string): string => marked.parseInline(md) as string;

/**
 * Which frontmatter blocks the page should add. A guide whose text already has its own version keeps it, so
 * the reader never sees the same list twice.
 */
export function pageBlocks(body: string): { audience: boolean; before: boolean; related: boolean } {
  // The phrase must be the whole heading or lead-in: "Before you start: what does not work yet" is another subject.
  const has = (words: string) => new RegExp(`^(#{2,6}\\s+([\\d.]+\\s+)?|\\*\\*)(${words})[\\s:.]*(\\*\\*|$)`, 'im').test(body);
  return {
    audience: !has('who (it is|this is|it.s) for'),
    before: !has('prerequisites|before you (start|begin)|what you need'),
    related: !has('related( (guides|information|topics|reading))?'),
  };
}

export interface Heading {
  depth: number;
  id: string;
  text: string;
}

/**
 * Renders a guide body to HTML. Headings get ids, the leading `#` title is dropped (the layout shows
 * it), links to sibling `.md` guides become links to their pages, and `[[kind:id]]` wikilinks to
 * other guides become links too; other wikilinks fall back to their id as text.
 */
export function renderGuide(
  body: string,
  knownSlugs: Set<string>,
  /** Maps a guide-relative image path (e.g. `images/a.png`) to its published URL; omit to leave images as authored. */
  imageUrl?: (rel: string) => string,
  labels: CalloutLabels = { note: 'Note', important: 'Important', warning: 'Warning', expectedResult: 'Expected result' },
  /** HTML to place under the heading with this id, e.g. a link to the video of that section. */
  afterHeading?: (id: string) => string,
): { html: string; headings: Heading[] } {
  const headings: Heading[] = [];
  const seen = new Map<string, number>();
  const renderer = new marked.Renderer();
  renderer.heading = (text: string, depth: number) => {
    let id = headingSlug(text);
    const n = seen.get(id) ?? 0;
    seen.set(id, n + 1);
    if (n > 0) id = `${id}-${n}`;
    if (depth === 2 || depth === 3) headings.push({ depth, id, text: text.replace(/<[^>]+>/g, '') });
    return `<h${depth} id="${id}">${text}</h${depth}>\n${afterHeading?.(id) ?? ''}`;
  };
  // Mermaid fences are drawn to a static SVG here, at build time, so no diagram code ships to the browser.
  // Colours are CSS variables (set in the guide page styles), so light/dark needs no redraw. A diagram the
  // renderer does not support (it covers flowchart, state, sequence, class, ER and XY chart) keeps its
  // source as readable text, and the build says so.
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const defaultCode = renderer.code.bind(renderer);
  renderer.code = (code: string, infostring: string | undefined, escaped: boolean) => {
    if ((infostring ?? '').trim().split(/\s+/)[0] !== 'mermaid') return defaultCode(code, infostring, escaped);
    try {
      const drawn = renderMermaidSVG(code, {
        bg: 'var(--k-diagram-bg)',
        fg: 'var(--k-diagram-fg)',
        accent: 'var(--kinetic-primary)',
        transparent: true,
      });
      // The renderer embeds an @import of Google Fonts in every SVG. The site has its own font stack, and the
      // import would break the offline package (and send readers' requests to a third party), so drop it.
      const svg = drawn.replace(/@import\s+url\([^)]*\);?/g, '');
      return `<figure class="k-diagram not-prose" role="img" aria-label="Diagram; a text explanation follows it.">${svg}</figure>\n`;
    } catch (e) {
      console.warn(`[guides] mermaid diagram not drawn (${(e as Error).message.split('\n')[0]}); showing its source`);
      return `<figure class="k-diagram not-prose"><pre><code>${esc(code)}</code></pre></figure>\n`;
    }
  };
  renderer.blockquote = (quote: string) => {
    const m = /^<p>\[!([A-Z]+)\]\s*/.exec(quote);
    const label = m && CALLOUTS[m[1] as keyof typeof CALLOUTS];
    if (!m || !label) return `<blockquote>\n${quote}</blockquote>\n`;
    // The label is text, so the meaning never depends on the colour.
    return `<div class="k-callout k-callout-${m[1].toLowerCase()}" role="note"><p class="k-callout-label">${labels[label]}</p>\n<p>${quote.slice(m[0].length)}</div>\n`;
  };
  renderer.image = (href: string, title: string | null, text: string) => {
    const rel = (href ?? '').replace(/^\.\//, '');
    const src = imageUrl && !/^[a-z][a-z0-9+.-]*:|^\/\//i.test(rel) ? imageUrl(rel) : rel;
    return `<img src="${src}" alt="${esc(text)}"${title ? ` title="${esc(title)}"` : ''} loading="lazy">`;
  };
  renderer.link = (href: string, title: string | null | undefined, text: string) => {
    const url = href ?? '';
    const external = /^https?:/.test(url);
    const md = /^(?:\.\/)?([\w.-]+)\.md(#.*)?$/.exec(url);
    let out = url;
    if (md) {
      // Sibling guides become page links; any other .md (ADRs, repo files) is not published, so keep the text only.
      if (!knownSlugs.has(md[1])) return text;
      out = `../${md[1]}/${md[2] ?? ''}`;
    } else if (!external && !url.startsWith('#') && !url.startsWith('mailto:')) {
      return text;
    }
    return `<a href="${out}"${title ? ` title="${title}"` : ''}${external ? ' rel="noopener"' : ''}>${text}</a>`;
  };
  const withoutTitle = body.replace(/^#\s+.+\n+/, '');
  const withLinks = withoutTitle.replace(/\[\[guide:([a-z0-9_-]+)\]\]/g, (_, slug) =>
    knownSlugs.has(slug) ? `[${slug}](${slug}.md)` : slug,
  );
  const html = marked.parse(withLinks, { renderer, gfm: true }) as string;
  return { html, headings };
}
