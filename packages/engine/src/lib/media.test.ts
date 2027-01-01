import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkMedia, mediaContentHash, readMp4, writeSidecar, type MediaPage, type MediaSidecar } from './media';

// Just enough MP4 for the header reader: ftyp, moov (mvhd + one trak per track), mdat.
const box = (type: string, body: Buffer) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
};
const mp4 = (seconds: number, tracks: string[], picture?: number) => {
  const header = (length: number) => {
    const b = Buffer.alloc(100);
    b.writeUInt32BE(1000, 12);
    b.writeUInt32BE(length * 1000, 16);
    return b;
  };
  const trak = (kind: string) => box('trak', box('mdia', Buffer.concat([...(picture === undefined ? [] : [box('mdhd', header(kind === 'vide' ? picture : seconds))]), box('hdlr', Buffer.concat([Buffer.alloc(8), Buffer.from(kind), Buffer.alloc(13)]))])));
  return Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('moov', Buffer.concat([box('mvhd', header(seconds)), ...tracks.map(trak)])), box('mdat', Buffer.alloc(64))]);
};

const page: MediaPage = { pageId: 'pay', steps: [{ type: 'action', stepId: 'open', textKey: 'o' }, { type: 'note', stepId: 'n', textKey: 'n' }, { type: 'assertion', stepId: 'paid', textKey: 'p' }] };
const locale = { pages: { pay: { title: 'Pay' } }, strings: { o: 'Open it.', n: 'Note.', p: 'It is paid.' } };
const VTT = 'WEBVTT\n\n00:00:03.000 --> 00:00:06.000\nOpen it.\n\n00:00:06.000 --> 00:00:09.000\nIt is paid.\n';

let pub: string;
let dir: string;
beforeEach(async () => {
  pub = await fs.mkdtemp(path.join(os.tmpdir(), 'kinetic-media-'));
  dir = path.join(pub, 'video-cache/v1.0');
});
afterEach(() => fs.remove(pub));

async function publish(over: Partial<MediaSidecar> = {}, file = mp4(12, ['vide', 'soun']), vtt = VTT) {
  await fs.outputFile(path.join(dir, 'en-US_pay.mp4'), file);
  await fs.outputFile(path.join(dir, 'en-US_pay.vtt'), vtt);
  await writeSidecar(dir, {
    pageId: 'pay', locale: 'en-US', docsVersion: 'v1.0', recorded: true, narration: 'kokoro',
    durationSeconds: 12, introSeconds: 2, outroSeconds: 1, viewport: { width: 1280, height: 720 },
    contentHash: mediaContentHash(page, locale),
    steps: [
      { stepId: 'open', type: 'action', start: 3, end: 6, anchor: { x: 1, y: 1, width: 10, height: 10 } },
      { stepId: 'paid', type: 'assertion', start: 6, end: 9, anchor: null },
    ],
    ...over,
  });
}
const codes = async (pages = [page], loc = locale, policy: 'required' | 'none' = 'required') =>
  (await checkMedia(pub, 'v1.0', pages, { 'en-US': loc }, policy)).map((d) => d.code);

describe('checkMedia', () => {
  it('accepts a complete, current video', async () => {
    await publish();
    expect(await codes()).toEqual([]);
  });

  it('accepts a page that is explicitly written-only, and rejects a video published for it', async () => {
    const written = [{ ...page, videoless: true }];
    expect(await codes(written)).toEqual([]);
    await publish();
    expect(await codes(written)).toEqual(['media-on-written-page']);
  });

  it('rejects a page that promises a video but has none', async () => {
    expect(await codes()).toEqual(['media-missing-video', 'media-missing-captions', 'media-missing-timing']);
  });

  it.each(['mp4', 'vtt', 'json'])('rejects a missing %s', async (ext) => {
    await publish();
    await fs.remove(path.join(dir, `en-US_pay.${ext}`));
    expect((await codes()).length).toBe(1);
  });

  it('rejects an overlay-only render', async () => {
    await publish({ recorded: false });
    expect(await codes()).toEqual(['media-no-recording']);
  });

  it('rejects a silent video unless the site allows it', async () => {
    await publish({ narration: null }, mp4(12, ['vide']));
    expect(await codes()).toEqual(['media-silent']);
    expect(await codes([page], locale, 'none')).toEqual([]);
    await publish({}, mp4(12, ['vide'])); // claims narration, has no audio track
    expect(await codes()).toEqual(['media-silent']);
  });

  it('rejects a video made from older narration', async () => {
    await publish();
    expect(await codes([page], { ...locale, strings: { ...locale.strings, o: 'Open the invoice.' } })).toEqual(['media-stale']);
  });

  it('rejects files that were swapped or damaged', async () => {
    await publish();
    await fs.writeFile(path.join(dir, 'en-US_pay.mp4'), mp4(12, ['vide', 'soun']).subarray(0, 120));
    expect(await codes()).toEqual(['media-checksum', 'media-malformed-video']);
  });

  it('rejects wrong length, step times outside the picture, and off-screen highlights', async () => {
    await publish({}, mp4(20, ['vide', 'soun']));
    expect(await codes()).toEqual(['media-duration']);
    await publish({}, mp4(12, ['vide', 'soun'], 9)); // the sound runs on after the picture has ended
    expect(await codes()).toEqual(['media-duration']);
    await publish({ steps: [{ stepId: 'open', type: 'action', start: 3, end: 6, anchor: { x: 1270, y: 1, width: 90, height: 9 } }, { stepId: 'paid', type: 'assertion', start: 6, end: 11.9, anchor: null }] });
    expect(await codes()).toEqual(['media-anchor', 'media-step-timing']);
  });

  it('rejects captions that are not captions, run over the end, or miss a step', async () => {
    await publish({}, undefined, 'hello');
    expect(await codes()).toEqual(['media-malformed-captions']);
    await publish({}, undefined, VTT.replace('00:00:09.000', '00:00:30.000'));
    expect(await codes()).toEqual(['media-caption-timing']);
    await publish({}, undefined, VTT.split('\n\n').slice(0, 2).join('\n\n'));
    expect(await codes()).toEqual(['media-caption-sync']);
  });

  it('rejects a video left behind by a removed page', async () => {
    await publish();
    expect(await codes([])).toEqual(['media-orphan']);
  });
});

it('readMp4 reads tracks and length, and refuses anything else', () => {
  expect(readMp4(mp4(7, ['vide']))).toEqual({ video: true, audio: false, seconds: 7 });
  expect(readMp4(Buffer.from('not a video at all'))).toBeNull();
  expect(readMp4(Buffer.alloc(0))).toBeNull();
});
