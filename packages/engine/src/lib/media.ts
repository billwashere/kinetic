import crypto from 'crypto';
import fs from 'fs-extra';
import path from 'path';
import type { Diagnostic } from '../knowledge/model';

/**
 * What a published video is, and whether it is complete.
 *
 * Every rendered walkthrough has three files in `video-cache/<version>/`: `<locale>_<page>.mp4`, `.vtt` and
 * `.json` (the sidecar below). The sidecar says how the video was made and where each step is in it: the
 * portal draws chapter markers from it, and the check uses it to refuse a video that is missing, out of date,
 * silent, or only an overlay. A page marked `videoless` is deliberately written-only and needs none of this.
 *
 * Reads files only (no ffprobe), so it also runs where the docs site is built without FFmpeg.
 */

export const MEDIA_SCHEMA_VERSION = 1;

export type NarrationPolicy = 'required' | 'none';

export interface MediaStep {
  stepId: string;
  type: 'action' | 'assertion';
  /** Seconds in the finished video, intro included. */
  start: number;
  end: number;
  anchor: { x: number; y: number; width: number; height: number } | null;
}

export interface MediaSidecar {
  schemaVersion: number;
  pageId: string;
  locale: string;
  docsVersion: string;
  /** False when the video is only the overlay, with no screen recording under it. */
  recorded: boolean;
  /** TTS provider that spoke the narration; null for a silent video. */
  narration: string | null;
  durationSeconds: number;
  introSeconds: number;
  outroSeconds: number;
  /** Viewport the anchors were measured in. */
  viewport: { width: number; height: number } | null;
  /** Hash of the title, steps and spoken text the video was made from. */
  contentHash: string;
  steps: MediaStep[];
  files: { mp4: string; vtt: string };
}

export interface MediaPage {
  pageId: string;
  videoless?: boolean;
  steps: { type: string; stepId: string; textKey?: string }[];
}

export interface MediaLocale {
  pages: Record<string, { title: string }>;
  strings: Record<string, string>;
}

const sha256 = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');
export const mediaBase = (locale: string, pageId: string) => `${locale}_${pageId}`;
const spoken = (p: MediaPage) => p.steps.filter((s) => s.type === 'action' || s.type === 'assertion');

/** Changes whenever the video would no longer match the written page. Anchors are left out: they drift by a pixel. */
export function mediaContentHash(page: MediaPage, locale: MediaLocale): string {
  return sha256(
    JSON.stringify([
      locale.pages[page.pageId]?.title ?? page.pageId,
      spoken(page).map((s) => [s.type, s.stepId, locale.strings[s.textKey ?? ''] ?? null]),
    ]),
  ).slice(0, 16);
}

/** Track kinds and length of an MP4's picture (a longer sound track must not hide missing frames), from its headers. Null when it is not a playable MP4. */
export function readMp4(buf: Buffer): { video: boolean; audio: boolean; seconds: number } | null {
  const out = { video: false, audio: false, seconds: 0 };
  let sawMoov = false;
  let sawData = false;
  let track = 0;
  let picture = 0;
  const walk = (from: number, to: number): boolean => {
    let at = from;
    while (at + 8 <= to) {
      let size = buf.readUInt32BE(at);
      const type = buf.toString('latin1', at + 4, at + 8);
      let head = 8;
      if (size === 1) {
        if (at + 16 > to) return false;
        size = Number(buf.readBigUInt64BE(at + 8));
        head = 16;
      } else if (size === 0) size = to - at;
      if (size < head || at + size > to) return false; // truncated or not an MP4
      const body = at + head;
      if (type === 'mdat') sawData = size > head;
      if (type === 'moov') sawMoov = true;
      if (type === 'moov' || type === 'trak' || type === 'mdia') {
        if (!walk(body, at + size)) return false;
      } else if (type === 'mvhd' || type === 'mdhd') {
        const v1 = buf[body] === 1;
        const scale = buf.readUInt32BE(body + (v1 ? 20 : 12));
        const length = v1 ? Number(buf.readBigUInt64BE(body + 24)) : buf.readUInt32BE(body + 16);
        const seconds = scale ? length / scale : 0;
        if (type === 'mvhd') out.seconds = seconds;
        else track = seconds;
      } else if (type === 'hdlr') {
        const kind = buf.toString('latin1', body + 8, body + 12);
        if (kind === 'vide') {
          out.video = true;
          picture = track;
        }
        if (kind === 'soun') out.audio = true;
      }
      at += size;
    }
    return at === to;
  };
  try {
    return walk(0, buf.length) && sawMoov && sawData ? { ...out, seconds: picture || out.seconds } : null;
  } catch {
    return null;
  }
}

/** Cue times in seconds, or null when the file is not WebVTT. */
export function readVtt(text: string): { start: number; end: number }[] | null {
  if (!/^\uFEFF?WEBVTT/.test(text)) return null;
  const sec = (h: string | undefined, m: string, s: string) => Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s);
  return [...text.matchAll(/^(?:(\d+):)?(\d\d):(\d\d\.\d{3}) --> (?:(\d+):)?(\d\d):(\d\d\.\d{3})/gm)].map((m) => ({
    start: sec(m[1], m[2], m[3]),
    end: sec(m[4], m[5], m[6]),
  }));
}

/** Hashes the finished files and writes the sidecar next to them. */
export async function writeSidecar(dir: string, meta: Omit<MediaSidecar, 'schemaVersion' | 'files'>): Promise<void> {
  const base = path.join(dir, mediaBase(meta.locale, meta.pageId));
  const files = { mp4: sha256(await fs.readFile(`${base}.mp4`)), vtt: sha256(await fs.readFile(`${base}.vtt`)) };
  await fs.writeJson(`${base}.json`, { schemaVersion: MEDIA_SCHEMA_VERSION, ...meta, files }, { spaces: 2 });
}

/** Everything wrong with one page's video in one locale. Empty means it is complete and current. */
export async function checkPageMedia(
  dir: string,
  docsVersion: string,
  page: MediaPage,
  code: string,
  locale: MediaLocale,
  narration: NarrationPolicy = 'required',
): Promise<Diagnostic[]> {
  const out: Diagnostic[] = [];
  const name = mediaBase(code, page.pageId);
  const err = (c: string, message: string) =>
    out.push({ severity: 'error', code: c, message: `${name}: ${message}`, nodeId: `procedure:${page.pageId}` });
  const read = (ext: string) => fs.readFile(path.join(dir, `${name}.${ext}`)).catch(() => null);
  const [mp4, vtt, json] = await Promise.all([read('mp4'), read('vtt'), read('json')]);

  if (page.videoless) {
    if (mp4) err('media-on-written-page', 'the page is marked videoless but a video is published for it');
    return out;
  }
  if (!mp4) err('media-missing-video', 'no MP4; record it, or mark the page videoless to publish it as written-only');
  if (!vtt) err('media-missing-captions', 'no WebVTT captions');
  if (!json) err('media-missing-timing', 'no timing sidecar; render the page again with "pnpm assemble"');
  if (!mp4 || !vtt || !json) return out;

  let m: MediaSidecar;
  try {
    m = JSON.parse(json.toString('utf8'));
    if (m.schemaVersion !== MEDIA_SCHEMA_VERSION || !Array.isArray(m.steps)) throw new Error('unknown schema');
  } catch (e) {
    err('media-bad-timing', `timing sidecar is not valid: ${(e as Error).message}`);
    return out;
  }
  if (m.pageId !== page.pageId || m.locale !== code || m.docsVersion !== docsVersion)
    err('media-wrong-page', `sidecar describes ${m.docsVersion}/${m.locale}/${m.pageId}`);
  if (sha256(mp4) !== m.files?.mp4) err('media-checksum', 'MP4 is not the file the sidecar describes');
  if (sha256(vtt) !== m.files?.vtt) err('media-checksum', 'captions are not the file the sidecar describes');
  if (!m.recorded) err('media-no-recording', 'video has no screen recording under the overlay');
  if (m.contentHash !== mediaContentHash(page, locale))
    err('media-stale', 'the steps or narration changed after the video was made; render it again');

  const info = readMp4(mp4);
  if (!info?.video) err('media-malformed-video', 'MP4 is truncated or has no video track');
  else {
    if (Math.abs(info.seconds - m.durationSeconds) > 0.5)
      err('media-duration', `MP4 is ${info.seconds.toFixed(1)} s, sidecar says ${m.durationSeconds.toFixed(1)} s`);
    if (narration === 'required' && (!m.narration || !info.audio))
      err('media-silent', 'narration is required but the video has none');
  }

  // Steps: the page's spoken steps, in order, inside the part between the intro and the outro.
  const want = spoken(page).filter((s) => locale.strings[s.textKey ?? '']).map((s) => s.stepId);
  if (want.join('\n') !== m.steps.map((s) => s.stepId).join('\n'))
    err('media-steps', 'timed steps are not the steps of the page');
  const last = m.durationSeconds - m.outroSeconds + 0.05;
  let prev = m.introSeconds - 0.05;
  for (const s of m.steps) {
    if (!(s.start >= prev && s.end > s.start && s.end <= last)) {
      err('media-step-timing', `step "${s.stepId}" (${s.start}–${s.end} s) overlaps another or falls outside the video`);
      break;
    }
    prev = s.end - 0.05;
    const a = s.anchor;
    if (a && m.viewport && (a.x < 0 || a.y < 0 || a.x + a.width > m.viewport.width + 1 || a.y + a.height > m.viewport.height + 1))
      err('media-anchor', `step "${s.stepId}" highlights an area outside the screen`);
  }

  const cues = readVtt(vtt.toString('utf8'));
  if (!cues?.length) err('media-malformed-captions', 'captions are not WebVTT or have no cues');
  else {
    if (cues.some((c, i) => c.end <= c.start || (i > 0 && c.start < cues[i - 1].end - 0.05) || c.end > last))
      err('media-caption-timing', 'captions overlap or run past the end of the video');
    const silent = m.steps.find((s) => !cues.some((c) => Math.abs(c.start - s.start) < 0.1));
    if (silent) err('media-caption-sync', `no caption starts with step "${silent.stepId}"`);
  }
  return out;
}

/** Checks every page in every locale that has the page. */
export async function checkMedia(
  publicDir: string,
  docsVersion: string,
  pages: MediaPage[],
  locales: Record<string, MediaLocale>,
  narration: NarrationPolicy = 'required',
): Promise<Diagnostic[]> {
  const dir = path.join(publicDir, 'video-cache', docsVersion);
  const out: Diagnostic[] = [];
  for (const code of Object.keys(locales).sort())
    for (const page of pages)
      if (locales[code].pages[page.pageId])
        out.push(...(await checkPageMedia(dir, docsVersion, page, code, locales[code], narration)));
  // A file nobody references is a leftover of a renamed or removed page: it ships but cannot be reached.
  const known = new Set(Object.keys(locales).flatMap((c) => pages.map((p) => mediaBase(c, p.pageId))));
  const files = (await fs.pathExists(dir)) ? await fs.readdir(dir) : [];
  for (const f of files.filter((x) => x.endsWith('.mp4')).sort())
    if (!known.has(f.slice(0, -4)))
      out.push({ severity: 'error', code: 'media-orphan', message: `${f} belongs to no page; delete it or restore the page` });
  return out;
}
