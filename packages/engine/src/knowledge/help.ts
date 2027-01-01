import type { LearningOutput } from './learning';
import type { GraphNode, LocalizedText, SkeletonPage } from './model';

/**
 * `knowledge/help.json`: which walkthroughs and guide sections help with which application screen. The
 * documented product fetches it to offer help for the screen the user is on, so it needs no catalogue of its
 * own. Paths are relative to `site/<docsVersion>/<locale>/` in the release. Titles only: nothing here is private,
 * and nothing here decides what a user may see.
 */
export const HELP_SCHEMA_VERSION = 1;

export interface HelpEntry {
  ref: string;
  /** Title per locale. */
  title: Record<string, string>;
  path: string;
  video: boolean;
  routes: string[];
  roles: string[];
  guides: { ref: string; title: Record<string, string>; path: string }[];
}

export interface HelpOutput {
  schemaVersion: number;
  docsVersion: string;
  defaultLocale: string;
  locales: string[];
  entries: HelpEntry[];
}

export function compileHelp(
  learning: LearningOutput,
  nodes: Pick<GraphNode, 'id' | 'pageId'>[],
  skeleton: SkeletonPage[],
  text: Record<string, Record<string, LocalizedText>>,
  docsVersion: string,
  defaultLocale: string,
): HelpOutput {
  const locales = Object.keys(text).sort();
  const titles = (id: string) => Object.fromEntries(locales.map((l) => [l, text[l][id]?.title ?? id]));
  const videoless = new Set(skeleton.filter((p) => p.videoless).map((p) => p.pageId));
  const known = new Set(nodes.map((n) => n.id));
  // The author's order, which follows the work: what to do first is offered first.
  const entries = Object.keys(learning.chapters)
    .filter((pageId) => learning.chapters[pageId].routes.length && known.has(`procedure:${pageId}`))
    .map((pageId): HelpEntry => {
      const c = learning.chapters[pageId];
      const video = !videoless.has(pageId);
      return {
        ref: `procedure:${pageId}`,
        title: titles(`procedure:${pageId}`),
        path: `${pageId}/${video ? '#watch' : ''}`,
        video,
        routes: c.routes,
        roles: c.roles,
        guides: c.guides.map((g) => ({
          ref: g.ref,
          title: titles(g.ref),
          path: `guides/${g.ref.slice('guide:'.length)}/${g.section ? `#${g.section}` : ''}`,
        })),
      };
    });
  return { schemaVersion: HELP_SCHEMA_VERSION, docsVersion, defaultLocale, locales, entries };
}
