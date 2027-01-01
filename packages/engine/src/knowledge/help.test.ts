import { expect, it } from 'vitest';
import { compileHelp } from './help';

it('lists the walkthrough and its guide section per application screen', () => {
  const t = (title: string) => ({ title, summary: '', titleFrom: 'en-US', summaryFrom: 'en-US' });
  const chapter = (routes: string[]) => ({ guides: [{ ref: 'guide:time', section: 'enter' }], routes, roles: ['employee'] });
  const help = compileHelp(
    { schemaVersion: 1, paths: [], playlists: [], chapters: { enter: chapter(['/timesheets']), written: chapter(['/x/:id']), noroute: chapter([]) } },
    ['enter', 'written', 'noroute'].map((p) => ({ id: `procedure:${p}`, pageId: p })),
    [{ pageId: 'enter', steps: [] }, { pageId: 'written', videoless: true, steps: [] }, { pageId: 'noroute', steps: [] }],
    { 'en-US': { 'procedure:enter': t('Enter time'), 'guide:time': t('Time') } },
    'v1.0',
    'en-US',
  );
  expect(help.entries.map((e) => [e.path, e.video])).toEqual([['enter/#watch', true], ['written/', false]]);
  expect(help.entries[0].title['en-US']).toBe('Enter time');
  expect(help.entries[0].guides[0]).toEqual({ ref: 'guide:time', title: { 'en-US': 'Time' }, path: 'guides/time/#enter' });
});
