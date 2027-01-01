import { describe, expect, it } from 'vitest';
import { compileLearning, layoutPath, parseLearningFile, type LearningFile } from './learning';

const nodes = [
  { id: 'guide:a', kind: 'guide' as const },
  { id: 'guide:b', kind: 'guide' as const },
  { id: 'guide:c', kind: 'guide' as const },
  { id: 'guide:d', kind: 'guide' as const },
  { id: 'procedure:create_project', kind: 'procedure' as const },
  { id: 'concept:ledger', kind: 'concept' as const },
];
const line = (id: string, stations: string[]) => ({ id, name: id.toUpperCase(), stations });
const path = (lines: ReturnType<typeof line>[], id = 'p'): LearningFile => ({ kind: 'path', id, title: 'P', summary: '', lines });
const compile = (...items: LearningFile[]) =>
  compileLearning(items.map((item, i) => ({ file: `f${i}.json`, item })), nodes);
const codes = (r: ReturnType<typeof compile>) => r.diagnostics.map((d) => d.code);

describe('parseLearningFile', () => {
  it('accepts a path and a playlist, defaulting the summary', () => {
    const p = parseLearningFile({ file: 'x', data: { kind: 'path', id: 'x', title: 'X', lines: [line('l', ['guide:a', 'guide:b'])] } });
    expect(p.diagnostics).toEqual([]);
    expect(p.item).toMatchObject({ kind: 'path', summary: '' });
    const q = parseLearningFile({ file: 'y', data: { kind: 'playlist', id: 'y', title: 'Y', items: ['guide:a'] } });
    expect(q.item?.kind).toBe('playlist');
  });

  it('reports schema problems with their path, and rejects unknown keys', () => {
    const r = parseLearningFile({ file: 'x', data: { kind: 'path', id: 'X!', title: 'X', lines: [line('l', ['guide:a'])], extra: 1 } });
    expect(r.item).toBeUndefined();
    expect(r.diagnostics.every((d) => d.code === 'invalid-learning' && d.file === 'x')).toBe(true);
    const msgs = r.diagnostics.map((d) => d.message).join('\n');
    expect(msgs).toMatch(/^id:/m);
    expect(msgs).toMatch(/lines\.0\.stations: a line needs at least two stations/);
    expect(msgs).toMatch(/extra/);
  });
});

describe('layoutPath', () => {
  it('places an interchange where both lines reach it, between their lanes', () => {
    const map = layoutPath([
      { id: 'one', name: '', colour: '', stations: ['guide:a', 'guide:b', 'guide:c'] },
      { id: 'two', name: '', colour: '', stations: ['guide:d', 'guide:c'] },
    ]);
    if ('cycle' in map) throw new Error('unexpected cycle');
    const at = Object.fromEntries(map.stations.map((s) => [s.ref, s]));
    expect(at['guide:c']).toMatchObject({ x: 2, y: 0.5, interchange: true, lines: ['one', 'two'], terminus: true });
    expect(at['guide:d']).toMatchObject({ x: 0, y: 1, interchange: false });
    expect(map.columns).toBe(3);
    expect(map.rows).toBe(2);
  });

  it('nudges a station that would sit on top of another', () => {
    const map = layoutPath([
      { id: 'one', name: '', colour: '', stations: ['guide:a', 'guide:b'] },
      { id: 'two', name: '', colour: '', stations: ['guide:c', 'guide:d'] },
      { id: 'three', name: '', colour: '', stations: ['guide:a', 'procedure:create_project'] },
    ]);
    if ('cycle' in map) throw new Error('unexpected cycle');
    // guide:a is on lanes 0 and 2 (y = 1), the same point as guide:c on lane 1.
    const ys = map.stations.filter((s) => s.x === 0).map((s) => s.y);
    expect(new Set(ys).size).toBe(ys.length);
  });

  it('names a pair when lines disagree about the order', () => {
    const map = layoutPath([
      { id: 'one', name: '', colour: '', stations: ['guide:a', 'guide:b'] },
      { id: 'two', name: '', colour: '', stations: ['guide:b', 'guide:a'] },
    ]);
    expect('cycle' in map && map.cycle.sort()).toEqual(['guide:a', 'guide:b']);
  });
});

describe('compileLearning', () => {
  it('compiles paths with default line colours, and playlists', () => {
    const r = compile(path([line('one', ['guide:a', 'procedure:create_project'])]), {
      kind: 'playlist',
      id: 'start',
      title: 'Start',
      summary: '',
      items: ['procedure:create_project', 'guide:b'],
    });
    expect(r.diagnostics).toEqual([]);
    expect(r.output.paths[0].lines[0].colour).toMatch(/^#[0-9a-f]{6}$/);
    expect(r.output.playlists[0].items).toEqual(['procedure:create_project', 'guide:b']);
  });

  it('rejects unknown references and node kinds a reader cannot open', () => {
    const r = compile(path([line('one', ['guide:a', 'guide:zzz', 'concept:ledger'])]));
    expect(codes(r)).toEqual(['learning-unknown-ref', 'learning-bad-ref']);
    expect(r.output.paths).toEqual([]);
  });

  it('rejects duplicate ids, duplicate lines, loops and conflicting order', () => {
    expect(codes(compile(path([line('one', ['guide:a', 'guide:b'])]), path([line('one', ['guide:a', 'guide:b'])])))).toEqual([
      'learning-duplicate-id',
    ]);
    expect(codes(compile(path([line('one', ['guide:a', 'guide:b']), line('one', ['guide:c', 'guide:d'])])))).toEqual([
      'learning-duplicate-line',
    ]);
    expect(codes(compile(path([line('one', ['guide:a', 'guide:b', 'guide:a'])])))).toEqual(['learning-loop']);
    expect(codes(compile(path([line('one', ['guide:a', 'guide:b']), line('two', ['guide:b', 'guide:a'])])))).toEqual([
      'learning-order',
    ]);
  });

  it('warns about a repeated playlist item but keeps the playlist', () => {
    const r = compile({ kind: 'playlist', id: 'x', title: 'X', summary: '', items: ['guide:a', 'guide:a'] });
    expect(r.diagnostics.map((d) => [d.severity, d.code])).toEqual([['warning', 'learning-repeat']]);
    expect(r.output.playlists).toHaveLength(1);
  });

  it('a path and a playlist may share an id', () => {
    const r = compile(path([line('one', ['guide:a', 'guide:b'])], 'x'), { kind: 'playlist', id: 'x', title: 'X', summary: '', items: ['guide:a'] });
    expect(r.diagnostics).toEqual([]);
  });
});

describe('journeys and chapter links', () => {
  const content = {
    anchors: new Map([['guide:a', new Set(['enter-time'])]]),
    steps: new Map([['create_project', new Set(['save'])]]),
  };
  const chapters = (c: object, id = 'links') => {
    const r = parseLearningFile({ file: 'c', data: { kind: 'chapters', id, chapters: c } });
    expect(r.diagnostics).toEqual([]);
    return r.item!;
  };
  const run = (...items: LearningFile[]) => compileLearning(items.map((item, i) => ({ file: `f${i}.json`, item })), nodes, content);

  it('keeps roles and optional branches beside the plain item list', () => {
    const r = compile({ kind: 'playlist', id: 'j', title: 'J', summary: '', items: ['guide:a', { ref: 'guide:b', role: 'Manager', optional: true }] });
    expect(r.diagnostics).toEqual([]);
    expect(r.output.playlists[0]).toMatchObject({
      items: ['guide:a', 'guide:b'],
      entries: [{ ref: 'guide:a', optional: false }, { ref: 'guide:b', role: 'Manager', optional: true }],
    });
    const none = compile({ kind: 'playlist', id: 'j', title: 'J', summary: '', items: [{ ref: 'guide:b', optional: true }] });
    expect(codes(none)).toContain('learning-no-main');
  });

  it('accepts a link whose guide, section and step exist', () => {
    const r = run(
      chapters({ create_project: { guides: [{ ref: 'guide:a', section: 'enter-time', step: 'save' }], routes: ['/projects/:id'] } }),
      { kind: 'playlist', id: 'j', title: 'J', summary: '', items: ['procedure:create_project'] },
    );
    expect(r.diagnostics).toEqual([]);
    expect(r.output.chapters.create_project.roles).toEqual([]);
  });

  it('rejects dangling pages, guides, sections and steps', () => {
    const r = run(
      chapters({
        nope: {},
        create_project: { guides: [{ ref: 'guide:zzz' }, { ref: 'guide:a', section: 'gone', step: 'gone' }] },
      }),
    );
    const errors = r.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code);
    expect(errors).toEqual(['chapter-unknown-page', 'chapter-unknown-guide', 'chapter-unknown-section', 'chapter-unknown-step']);
  });

  it('warns about a walkthrough with no guide and no journey', () => {
    expect(codes(run(chapters({})))).toEqual(['chapter-no-guide', 'chapter-not-in-journey']);
  });
});
