import { z } from 'zod';
import { SCHEMA_VERSION, SLUG_RE } from './registry';
import type { Diagnostic, GraphNode } from './model';

/**
 * Learning paths (drawn as a subway map) and playlists.
 *
 * Both are curated sequences over nodes that already exist in the graph: a station or playlist item
 * is a `guide:<slug>` or a `procedure:<pageId>`, never new content. A learning path has one or more
 * lines; a node on two lines is an interchange. A playlist is one ordered queue a reader plays through; an
 * item can name the role that does it and can be an optional branch. A `chapters` file ties walkthroughs to the
 * written procedure they show and to the application screens they help with.
 *
 * Pure: parsing, validation and layout take values and return values. Layout is computed here, at
 * compile time, so the portal only draws coordinates and needs no engine code.
 */

/** Node kinds a reader can open as a page: guides and walkthroughs. */
export const LEARNABLE_KINDS = ['guide', 'procedure'] as const;

const Slug = z.string().regex(SLUG_RE, 'must be lowercase letters, digits, "-" or "_"');
const Ref = z.string().regex(/^[a-z]+:[a-z0-9]+(?:[-_][a-z0-9]+)*$/, 'must be "<kind>:<id>"');
const Colour = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #rrggbb colour');

const LineSchema = z
  .object({
    id: Slug,
    name: z.string().min(1),
    colour: Colour.optional(),
    stations: z.array(Ref).min(2, 'a line needs at least two stations'),
  })
  .strict();

const PathSchema = z
  .object({
    kind: z.literal('path'),
    id: Slug,
    title: z.string().min(1),
    summary: z.string().default(''),
    audience: z.string().optional(),
    lines: z.array(LineSchema).min(1),
  })
  .strict();

/** A playlist item: just a reference, or a reference with its place in the journey. */
const ItemSchema = z.union([
  Ref,
  z
    .object({
      ref: Ref,
      /** Who does this part, when a journey is handed from one role to another. */
      role: z.string().min(1).optional(),
      /** A side branch: listed and playable, but not part of the main sequence. */
      optional: z.boolean().optional(),
    })
    .strict(),
]);

const PlaylistSchema = z
  .object({
    kind: z.literal('playlist'),
    id: Slug,
    title: z.string().min(1),
    summary: z.string().default(''),
    audience: z.string().optional(),
    items: z.array(ItemSchema).min(1),
  })
  .strict();

const ChapterSchema = z
  .object({
    /** The written procedures this walkthrough demonstrates. */
    guides: z
      .array(
        z
          .object({
            ref: Ref,
            /** Heading anchor in the guide: the link appears beside that section. */
            section: z.string().min(1).optional(),
            /** Step the video opens at. Defaults to the beginning. */
            step: z.string().min(1).optional(),
          })
          .strict(),
      )
      .default([]),
    /** Application screens this helps with, e.g. "/timesheets" or "/parties/:id". */
    routes: z.array(z.string().regex(/^\/[a-zA-Z0-9/:_.-]*$/, 'must be an application path such as "/parties/:id"')).default([]),
    /** Application roles to suggest it to first. Only orders suggestions; it hides nothing and grants nothing. */
    roles: z.array(z.string().min(1)).default([]),
  })
  .strict();

const ChaptersSchema = z
  .object({ kind: z.literal('chapters'), id: Slug, chapters: z.record(z.string(), ChapterSchema) })
  .strict();

export const LearningFileSchema = z.discriminatedUnion('kind', [PathSchema, PlaylistSchema, ChaptersSchema]);
export type LearningFile = z.infer<typeof LearningFileSchema>;
export type LearningPathSource = z.infer<typeof PathSchema>;
export type PlaylistSource = z.infer<typeof PlaylistSchema>;

/** Colours for lines that do not set one: distinct hues, each ≥ 3:1 against white and near-black. */
export const LINE_PALETTE = ['#2563eb', '#dc2626', '#16a34a', '#d97706', '#9333ea', '#0891b2', '#db2777', '#4d7c0f'];

export interface MapStation {
  ref: string;
  /** Column (0-based): order along the map. */
  x: number;
  /** Row, in line lanes; fractional for an interchange between lanes. */
  y: number;
  lines: string[];
  interchange: boolean;
  /** First or last station of some line. */
  terminus: boolean;
}

export interface CompiledLine {
  id: string;
  name: string;
  colour: string;
  stations: string[];
}

export interface CompiledPath {
  id: string;
  title: string;
  summary: string;
  audience?: string;
  lines: CompiledLine[];
  map: { columns: number; rows: number; stations: MapStation[] };
}

export interface CompiledPlaylist {
  id: string;
  title: string;
  summary: string;
  audience?: string;
  items: string[];
  /** The same items with their role and whether they are optional branches. */
  entries: PlaylistEntry[];
}

export interface PlaylistEntry {
  ref: string;
  role?: string;
  optional: boolean;
}

/** One walkthrough's links, keyed by page id in `LearningOutput.chapters`. */
export type Chapter = z.infer<typeof ChapterSchema>;

export interface LearningOutput {
  schemaVersion: number;
  paths: CompiledPath[];
  playlists: CompiledPlaylist[];
  chapters: Record<string, Chapter>;
}

export interface LearningSource {
  file: string;
  data: unknown;
}

/** Parses one source file; schema problems become diagnostics, not exceptions. */
export function parseLearningFile(src: LearningSource): { item?: LearningFile; diagnostics: Diagnostic[] } {
  const r = LearningFileSchema.safeParse(src.data);
  if (r.success) return { item: r.data, diagnostics: [] };
  return {
    diagnostics: r.error.issues.map((i) => ({
      severity: 'error' as const,
      code: 'invalid-learning',
      message: `${i.path.join('.') || '(root)'}: ${i.message}`,
      file: src.file,
    })),
  };
}

/**
 * Columns by longest path over every line's station order, so a station shared by two lines sits where
 * both lines reach it. Returns null (and the offending pair) when the lines disagree about the order.
 */
function columns(lines: CompiledLine[]): { col: Map<string, number> } | { cycle: [string, string] } {
  const succ = new Map<string, Set<string>>();
  const indeg = new Map<string, number>();
  const order: string[] = [];
  const add = (s: string) => {
    if (!succ.has(s)) {
      succ.set(s, new Set());
      indeg.set(s, 0);
      order.push(s);
    }
  };
  for (const l of lines) {
    l.stations.forEach(add);
    for (let i = 1; i < l.stations.length; i++) {
      const [a, b] = [l.stations[i - 1], l.stations[i]];
      if (!succ.get(a)!.has(b)) {
        succ.get(a)!.add(b);
        indeg.set(b, indeg.get(b)! + 1);
      }
    }
  }
  const col = new Map<string, number>(order.map((s) => [s, 0]));
  const queue = order.filter((s) => indeg.get(s) === 0);
  let seen = 0;
  while (queue.length) {
    const s = queue.shift()!;
    seen++;
    for (const t of succ.get(s)!) {
      col.set(t, Math.max(col.get(t)!, col.get(s)! + 1));
      indeg.set(t, indeg.get(t)! - 1);
      if (indeg.get(t) === 0) queue.push(t);
    }
  }
  if (seen === order.length) return { col };
  // Name one edge inside the cycle so the author can find it.
  const stuck = order.filter((s) => indeg.get(s)! > 0);
  const a = stuck[0];
  const b = [...succ.get(a)!].find((t) => stuck.includes(t)) ?? a;
  return { cycle: [a, b] };
}

/** Station positions: column from the shared order, row = mean lane of the lines through the station. */
export function layoutPath(lines: CompiledLine[]): CompiledPath['map'] | { cycle: [string, string] } {
  const c = columns(lines);
  if ('cycle' in c) return c;
  const through = new Map<string, number[]>();
  lines.forEach((l, lane) => l.stations.forEach((s) => through.set(s, [...(through.get(s) ?? []), lane])));
  const ends = new Set(lines.flatMap((l) => [l.stations[0], l.stations[l.stations.length - 1]]));

  const stations: MapStation[] = [...through.entries()].map(([ref, lanes]) => ({
    ref,
    x: c.col.get(ref)!,
    y: lanes.reduce((a, b) => a + b, 0) / lanes.length,
    lines: lanes.map((i) => lines[i].id),
    interchange: lanes.length > 1,
    terminus: ends.has(ref),
  }));
  // Two stations can land on one point (e.g. an interchange between lanes 0 and 2, and a station on lane 1
  // in the same column). Nudge the later one down a little so neither is hidden.
  stations.sort((a, b) => a.x - b.x || a.y - b.y || a.ref.localeCompare(b.ref));
  for (let i = 1; i < stations.length; i++) {
    const p = stations[i - 1];
    if (stations[i].x === p.x && Math.abs(stations[i].y - p.y) < 0.4) stations[i].y = p.y + 0.4;
  }
  return {
    columns: Math.max(...stations.map((s) => s.x)) + 1,
    rows: Math.max(lines.length, Math.ceil(Math.max(...stations.map((s) => s.y)) + 1)),
    stations,
  };
}

/** What references inside guides and walkthroughs are checked against. Absent parts are not checked. */
export interface LearningContent {
  /** Heading anchors by guide id. */
  anchors?: Map<string, Set<string>>;
  /** Spoken step ids by page id. */
  steps?: Map<string, Set<string>>;
}

/**
 * Validates parsed learning files against the graph's nodes and compiles them. Every reference must be
 * a guide or procedure in the graph; ids are unique per kind; a line visits a station once; lines that
 * share stations must agree on their order (the map reads left to right).
 */
export function compileLearning(
  sources: { file: string; item: LearningFile }[],
  nodes: Pick<GraphNode, 'id' | 'kind'>[],
  content: LearningContent = {},
): { output: LearningOutput; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const kindOf = new Map(nodes.map((n) => [n.id, n.kind as string]));
  const err = (file: string, code: string, message: string) =>
    diagnostics.push({ severity: 'error', code, message, file });
  const checkRefs = (file: string, where: string, refs: string[]) => {
    for (const r of refs) {
      const k = kindOf.get(r);
      if (!k) err(file, 'learning-unknown-ref', `${where}: "${r}" is not a node in the graph`);
      else if (!(LEARNABLE_KINDS as readonly string[]).includes(k))
        err(file, 'learning-bad-ref', `${where}: "${r}" is a ${k}; only guides and procedures can be stations or items`);
    }
  };

  const paths: CompiledPath[] = [];
  const playlists: CompiledPlaylist[] = [];
  const chapters: Record<string, Chapter> = {};
  const seen = { path: new Map<string, string>(), playlist: new Map<string, string>(), chapters: new Map<string, string>() };

  for (const { file, item } of [...sources].sort((a, b) => a.item.id.localeCompare(b.item.id) || a.file.localeCompare(b.file))) {
    const prior = seen[item.kind].get(item.id);
    if (prior) {
      err(file, 'learning-duplicate-id', `${item.kind} "${item.id}" is also defined in ${prior}`);
      continue;
    }
    seen[item.kind].set(item.id, file);
    const before = diagnostics.length;

    if (item.kind === 'playlist') {
      const entries: PlaylistEntry[] = item.items.map((i) => (typeof i === 'string' ? { ref: i, optional: false } : { ref: i.ref, role: i.role, optional: i.optional ?? false }));
      const items = entries.map((e) => e.ref);
      checkRefs(file, `playlist "${item.id}"`, items);
      if (entries.every((e) => e.optional)) err(file, 'learning-no-main', `playlist "${item.id}" has only optional items`);
      const dup = items.find((r, i) => items.indexOf(r) !== i);
      if (dup) diagnostics.push({ severity: 'warning', code: 'learning-repeat', message: `playlist "${item.id}" lists "${dup}" more than once`, file });
      if (diagnostics.slice(before).some((d) => d.severity === 'error')) continue;
      playlists.push({ id: item.id, title: item.title, summary: item.summary, audience: item.audience, items, entries });
      continue;
    }

    if (item.kind === 'chapters') {
      for (const [pageId, c] of Object.entries(item.chapters)) {
        if (kindOf.get(`procedure:${pageId}`) !== 'procedure') {
          err(file, 'chapter-unknown-page', `"${pageId}" is not a walkthrough`);
          continue;
        }
        if (chapters[pageId]) err(file, 'chapter-duplicate', `"${pageId}" has chapter links in two files`);
        for (const g of c.guides) {
          if (kindOf.get(g.ref) !== 'guide') err(file, 'chapter-unknown-guide', `"${pageId}": "${g.ref}" is not a guide`);
          else if (g.section && content.anchors && !content.anchors.get(g.ref)?.has(g.section))
            err(file, 'chapter-unknown-section', `"${pageId}": ${g.ref} has no heading "#${g.section}"`);
          if (g.step && content.steps && !content.steps.get(pageId)?.has(g.step))
            err(file, 'chapter-unknown-step', `"${pageId}" has no step "${g.step}"`);
        }
        chapters[pageId] = c;
      }
      continue;
    }

    const lineIds = new Set<string>();
    const lines: CompiledLine[] = item.lines.map((l, i) => {
      if (lineIds.has(l.id)) err(file, 'learning-duplicate-line', `path "${item.id}": line "${l.id}" is defined twice`);
      lineIds.add(l.id);
      checkRefs(file, `path "${item.id}" line "${l.id}"`, l.stations);
      const dup = l.stations.find((s, j) => l.stations.indexOf(s) !== j);
      if (dup) err(file, 'learning-loop', `path "${item.id}" line "${l.id}" visits "${dup}" twice`);
      return { id: l.id, name: l.name, colour: l.colour ?? LINE_PALETTE[i % LINE_PALETTE.length], stations: l.stations };
    });
    if (diagnostics.slice(before).some((d) => d.severity === 'error')) continue;
    const map = layoutPath(lines);
    if ('cycle' in map) {
      err(file, 'learning-order', `path "${item.id}": lines disagree about the order of "${map.cycle[0]}" and "${map.cycle[1]}"`);
      continue;
    }
    paths.push({ id: item.id, title: item.title, summary: item.summary, audience: item.audience, lines, map });
  }

  // Once a site links its walkthroughs to guides, each one should have a guide and a place in a journey.
  const linkFile = [...seen.chapters.values()][0];
  if (linkFile) {
    const placed = new Set([...playlists.flatMap((p) => p.items), ...paths.flatMap((p) => p.lines.flatMap((l) => l.stations))]);
    for (const n of nodes) {
      if (n.kind !== 'procedure') continue;
      const warn = (code: string, message: string) => diagnostics.push({ severity: 'warning', code, message, file: linkFile, nodeId: n.id });
      if (!chapters[n.id.slice('procedure:'.length)]?.guides.length) warn('chapter-no-guide', 'walkthrough is not linked to a written guide');
      if (!placed.has(n.id)) warn('chapter-not-in-journey', 'walkthrough is in no playlist or learning path');
    }
  }
  return { output: { schemaVersion: SCHEMA_VERSION, paths, playlists, chapters }, diagnostics };
}
