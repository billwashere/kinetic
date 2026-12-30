import fs from 'fs-extra';
import path from 'path';
import { dirs, workspace } from './workspace.mjs';
import { loadKnowledge, guidesFor, searchEntriesFor, type GuideItem } from './knowledge';

export interface Walkthrough {
  id: string;
  title: string;
  description: string;
  group: string;
  area: string;
  hasVideo: boolean;
}

export interface HomeData {
  version: string;
  locales: string[];
  guides: GuideItem[];
  guideCount: number;
  walkthroughs: Walkthrough[];
  hasExplorer: boolean;
}

const plain = (md: string) => md.replace(/\*\*|__|[*_`]/g, '').trim();

export async function homeLocales(): Promise<string[]> {
  if (!(await fs.pathExists(dirs.locales))) return [];
  return (await fs.readdir(dirs.locales))
    .filter((f: string) => f.endsWith('.json'))
    .map((f: string) => path.basename(f, '.json'))
    .sort();
}

/** What the home page for one locale shows: guides by category, walkthroughs, and whether the explorer exists. */
export async function homeData(locale: string): Promise<HomeData> {
  const knowledge = loadKnowledge();
  const locales = await homeLocales();
  let version = knowledge?.docsVersion ?? 'v1.0';
  const walkthroughs: Walkthrough[] = [];
  try {
    if (!knowledge) version = (await fs.readdir(dirs.generated)).sort().at(-1) ?? version;
    const skeleton = await fs.readJson(
      path.join(dirs.generated, version, 'extracted-skeleton.json'),
    );
    const pages = (await fs.readJson(path.join(dirs.locales, `${locale}.json`))).pages ?? {};
    for (const p of skeleton) {
      walkthroughs.push({
        id: p.pageId,
        title: pages[p.pageId]?.title ?? p.pageId,
        description: plain(pages[p.pageId]?.description ?? ''),
        group: (pages[p.pageId]?.breadcrumbs ?? [])[0] ?? '',
        area:
          workspace.navAreas?.[(pages[p.pageId]?.breadcrumbs ?? [])[0]] ??
          (pages[p.pageId]?.breadcrumbs ?? [])[0] ??
          '',
        hasVideo:
          !p.videoless &&
          fs.existsSync(
            path.join(dirs.public, 'video-cache', version, `${locale}_${p.pageId}.mp4`),
          ),
      });
    }
  } catch {
    /* no walkthroughs built */
  }
  const guides: GuideItem[] = knowledge ? guidesFor(knowledge, locale) : [];
  return {
    version,
    locales,
    guides,
    guideCount: guides.length,
    walkthroughs,
    hasExplorer: !!knowledge && (process.env.KINETIC_EXPLORER_PATH ?? '../explorer/') !== '',
  };
}

export type Catalogue = 'guides' | 'walkthroughs' | 'developer';
export const catalogues = ['guides', 'walkthroughs', 'developer'] as const;
export interface HomeItem {
  id: string;
  title: string;
  summary: string;
  area: string;
  kind: string;
  url: string;
}
export function browseUrl(
  base: string,
  d: HomeData,
  locale: string,
  section: Catalogue,
  area?: string,
) {
  return `${base}${d.version}/${locale}/browse/${section}/${area ? '?area=' + encodeURIComponent(area) : ''}`;
}
export function isDeveloper(g: GuideItem): boolean {
  return (
    g.area?.toLocaleLowerCase() ===
    (workspace.guideAudiencePolicy?.developerArea ?? 'Developer').toLocaleLowerCase()
  );
}
export function homeItems(d: HomeData, base: string, locale: string) {
  const prefix = `${base}${d.version}/${locale}/`;
  const asGuide = (g: GuideItem): HomeItem => ({
    id: g.id,
    title: g.title,
    summary: g.summary,
    area: g.area ?? '',
    kind: g.docType,
    url: prefix + 'guides/' + g.slug + '/',
  });
  return {
    guides: d.guides.filter((g) => !isDeveloper(g)).map(asGuide),
    developer: d.guides.filter(isDeveloper).map(asGuide),
    walkthroughs: d.walkthroughs.map((w) => ({
      id: 'procedure:' + w.id,
      title: w.title,
      summary: w.description,
      area: w.area,
      kind: w.hasVideo ? 'video' : 'steps',
      url: prefix + w.id + '/',
    })),
  };
}
export function homeSearch(d: HomeData, base: string, locale: string) {
  const items = homeItems(d, base, locale);
  const knowledge = loadKnowledge();
  const explorer = process.env.KINETIC_EXPLORER_PATH ?? '../explorer/';
  return [
    ...Object.values(items)
      .flat()
      .map((i) => ({ ...i, kind: 'guide' })),
    ...(knowledge && explorer
      ? searchEntriesFor(
          knowledge,
          locale,
          (id) => base + explorer + '#' + encodeURIComponent(id),
        ).filter((e) => e.kind !== 'guide')
      : []),
  ];
}
/** Defaults are deterministic; explicit stable content IDs take precedence, but missing entries never create broken links. */
export function homeSelection(
  items: ReturnType<typeof homeItems>,
  config = workspace.homepage ?? {},
) {
  const everyday = [...items.guides, ...items.walkthroughs];
  const sections = [
    ['guides', items.guides],
    ['walkthroughs', items.walkthroughs],
  ] as const;
  const derived = new Map<
    string,
    { area: string; section: 'guides' | 'walkthroughs'; count: number }
  >();
  for (const [section, entries] of sections) {
    for (const item of entries) {
      if (!item.area) continue;
      const previous = derived.get(item.area);
      if (previous && previous.section === section) previous.count++;
      else if (!previous) derived.set(item.area, { area: item.area, section, count: 1 });
    }
  }
  const topics =
    config.topics === undefined
      ? [...derived.values()]
          .sort((a, b) => b.count - a.count || a.area.localeCompare(b.area))
          .slice(0, 6)
      : (config.topics as { area: string; section: 'guides' | 'walkthroughs'; label?: string }[])
          .filter((t) => items[t.section]?.some((i) => i.area === t.area))
          .slice(0, 6);
  const tasks =
    config.featured === undefined
      ? [
          ...items.guides.filter((g) => g.kind === 'how-to'),
          ...items.walkthroughs,
          ...items.guides.filter((g) => g.kind === 'tutorial'),
        ].slice(0, 4)
      : [...new Set(config.featured as string[])]
          .flatMap((id) => everyday.filter((i) => i.id === id))
          .slice(0, 4);
  return { topics, tasks };
}
