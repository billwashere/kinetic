import fs from 'fs-extra';
import path from 'path';
import { dirs } from './workspace.mjs';
import { knowledgeDir, guidesFor, searchEntriesFor, blurb, type Knowledge } from './knowledge';
import { guideNavEntries, walkthroughNavEntries, type NavEntry } from './nav';
import { uiStrings } from '../config';

/**
 * Learning paths (subway maps) and playlists, read from the compiled `learning.json` that
 * `knowledge:compile` writes next to the graph. Station positions are computed by the engine; this
 * module only resolves references to titles and URLs.
 */

export interface MapStation {
  ref: string;
  x: number;
  y: number;
  lines: string[];
  interchange: boolean;
  terminus: boolean;
}
export interface Line {
  id: string;
  name: string;
  colour: string;
  stations: string[];
}
export interface LearningPath {
  id: string;
  title: string;
  summary: string;
  audience?: string;
  lines: Line[];
  map: { columns: number; rows: number; stations: MapStation[] };
}
export interface Playlist {
  id: string;
  title: string;
  summary: string;
  audience?: string;
  items: string[];
}
export interface Learning {
  paths: LearningPath[];
  playlists: Playlist[];
}

/** A station or playlist item resolved to something a reader can open. */
export interface Stop {
  ref: string;
  kind: 'guide' | 'procedure';
  title: string;
  summary: string;
  url: string;
  videoUrl: string | null;
  vttUrl: string | null;
}

export function loadLearning(dir = knowledgeDir()): Learning | null {
  try {
    const l = fs.readJsonSync(path.join(dir, 'learning.json'));
    return l.paths.length || l.playlists.length ? { paths: l.paths, playlists: l.playlists } : null;
  } catch {
    return null;
  }
}

/** Resolves refs for one version × locale. `root` is the page's relative path to the site root. */
export function stopResolver(knowledge: Knowledge, version: string, locale: string, root: string): (ref: string) => Stop {
  const text = knowledge.text[locale] ?? knowledge.text['en-US'] ?? {};
  const media = (rel: string) => (fs.existsSync(path.join(dirs.public, rel)) ? `${root}${rel}` : null);
  return (ref) => {
    const id = ref.slice(ref.indexOf(':') + 1);
    const kind = ref.startsWith('guide:') ? 'guide' : 'procedure';
    const pageId = knowledge.nodes.get(ref)?.pageId ?? id;
    return {
      ref,
      kind,
      title: text[ref]?.title ?? id,
      summary: blurb(text[ref]?.summary ?? '', 220),
      url: kind === 'guide' ? `${root}${version}/${locale}/guides/${id}/` : `${root}${version}/${locale}/${pageId}/`,
      videoUrl: kind === 'procedure' ? media(`video-cache/${version}/${locale}_${pageId}.mp4`) : null,
      vttUrl: kind === 'procedure' ? media(`video-cache/${version}/${locale}_${pageId}.vtt`) : null,
    };
  };
}

export const learnUrl = (root: string, version: string, locale: string) => `${root}${version}/${locale}/learn/`;

/** Menu entries for the learning section, so the side menu is the same on every page. */
export function learningNavEntries(learning: Learning | null, root: string, version: string, locale: string): NavEntry[] {
  if (!learning) return [];
  const ui = uiStrings(locale);
  const base = learnUrl(root, version, locale);
  return [
    ...learning.paths.map((p) => ({ id: `path:${p.id}`, title: p.title, url: `${base}paths/${p.id}/`, group: ui.learningPaths, subgroup: null, section: ui.learn })),
    ...learning.playlists.map((p) => ({ id: `playlist:${p.id}`, title: p.title, url: `${base}playlists/${p.id}/`, group: ui.playlists, subgroup: null, section: ui.learn })),
  ];
}

/** Everything DocLayout needs that is the same on every learning page of one version × locale. */
export async function learnChrome(knowledge: Knowledge, learning: Learning, locale: string, root: string, here: string) {
  const version = knowledge.docsVersion;
  const ui = uiStrings(locale);
  const guides = guidesFor(knowledge, locale);
  const guideUrl = (slug: string) => `${root}${version}/${locale}/guides/${slug}/`;
  const walk = await walkthroughNavEntries(version, locale, (id) => `${root}${version}/${locale}/${id}/`, ui.walkthroughs);
  const guideEntries = guideNavEntries(guides, guideUrl, ui.guides);
  const explorerPath = process.env.KINETIC_EXPLORER_PATH ?? '../explorer/';
  const explorerUrl = (id: string) => (explorerPath ? `${root}${explorerPath}#${encodeURIComponent(id)}` : null);
  const sections: { key: 'howTo' | 'guides' | 'learn' | 'explanation'; url: string; active: boolean }[] = [];
  if (walk[0]) sections.push({ key: 'howTo', url: walk[0].url, active: false });
  if (guideEntries[0]) sections.push({ key: 'guides', url: guideEntries[0].url, active: false });
  sections.push({ key: 'learn', url: learnUrl(root, version, locale), active: true });
  if (explorerPath) sections.push({ key: 'explanation', url: `${root}${explorerPath}`, active: false });
  const localesDir = dirs.locales;
  const allLocales = (await fs.readdir(localesDir)).filter((f: string) => f.endsWith('.json')).map((f: string) => path.basename(f, '.json'));
  const localeData = await fs.readJson(path.join(localesDir, `${locale}.json`));
  return {
    allVersions: [version],
    currentVersion: version,
    versionUrls: { [version]: `${root}${version}/${locale}/${here}` },
    allLocales,
    localeUrls: Object.fromEntries(allLocales.map((l: string) => [l, `${root}${version}/${l}/${here}`])),
    currentLocale: locale,
    dir: localeData.dir ?? 'ltr',
    lang: localeData.locale ?? locale,
    root,
    sections,
    menuItems: [...walk, ...guideEntries, ...learningNavEntries(learning, root, version, locale)],
    searchEntries: [
      ...guides.map((g) => ({ url: guideUrl(g.slug), title: g.title, summary: g.summary, kind: 'guide' })),
      ...searchEntriesFor(knowledge, locale, explorerUrl).filter((e) => e.kind !== 'guide'),
    ],
  };
}
