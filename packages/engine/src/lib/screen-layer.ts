import path from 'path';
import fs from 'fs-extra';
import { execa } from 'execa';
import type { PageTimingSchedule } from './timing-schedule';
import type { RecordingTimings } from './doc-extractor';

/**
 * The screen-recording layer. The React composition only draws the overlay (subtitles, anchors,
 * watermark) on a transparent background; FFmpeg puts it over the Playwright recording here.
 *
 * The recording is real time (remote pages can take 20 s to render) while narration sets the pace of
 * the video, so each narrated step shows a window of the recording that starts shortly before the
 * step happened, runs for the step's narration slot, and holds its last frame if the recording ends
 * first. Waiting between steps is simply never shown.
 */

export interface ScreenSegment {
  /** Where in the recording this segment starts, in seconds. */
  srcStart: number;
  /** How long it plays in the final video, in seconds. */
  duration: number;
  /** Hold the single frame at srcStart instead of playing. */
  freeze: boolean;
  /**
   * Seconds of the recording to actually play from srcStart; the last frame is then held for the rest of
   * `duration`. Keeps a long narration from running on into the next step's page. Defaults to `duration`.
   */
  play?: number;
  /** Playback rate. Above 1 when an action took longer than its narration, so it is shown whole. Default 1. */
  speed?: number;
}

/** Seconds of the recording shown before an action's click, so the viewer sees what is being clicked. */
export const ACTION_LEAD_SECONDS = 1.2;
/** Seconds shown before an assertion held, so the result is on screen for its narration. */
export const ASSERTION_LEAD_SECONDS = 0.3;
/** Seconds shown after an assertion held, so a message that slides in has arrived before the picture is held. */
export const ASSERTION_SETTLE_SECONDS = 0.35;
/** Longest stretch between an assertion and the next step that is still shown (closing a message, scrolling on). */
export const MAX_BRIDGE_SECONDS = 2;

/**
 * The recording's clock starts at its first painted frame, not at page creation, so step times are
 * shifted by the offset between the two clocks (negative when the video clock runs ahead).
 */
/** How long the spec shows the sync marker (flashSyncMarker) plus a margin; no clip may start inside it. */
export const SYNC_MARKER_SECONDS = 0.4;
export const SYNC_MARKER_MARGIN = 0.15;

/** The earliest second of the recording a clip may start at, so the marker flash is never shown. */
export function firstSafeSecond(t: Pick<RecordingTimings, 'videoSyncSeconds'>): number {
  return t.videoSyncSeconds === undefined ? 0 : t.videoSyncSeconds + SYNC_MARKER_SECONDS + SYNC_MARKER_MARGIN;
}

export function videoClockOffset(
  t: Pick<RecordingTimings, 'endMs' | 'videoSeconds' | 'syncMs' | 'videoSyncSeconds'>,
): number {
  // Exact: the sync marker was flashed at syncMs and found at videoSyncSeconds in the recording.
  if (t.syncMs !== undefined && t.videoSyncSeconds !== undefined) return t.syncMs / 1000 - t.videoSyncSeconds;
  // Fallback: both clocks end when the page closes. Only ever moves the cut later in the recording.
  if (t.endMs === undefined || t.videoSeconds === undefined) return 0;
  return Math.max(0, t.endMs / 1000 - t.videoSeconds);
}

/** Longest pause on the control before an action, so the viewer can find it while the narration names it. */
export const MAX_HOLD_SECONDS = 2;
/** The result of an action stays visible for at least this long before the next step. */
export const MIN_RESULT_SECONDS = 1.5;

export interface ActionPlan {
  /** Seconds the frame before the action is held, with the spotlight on. */
  hold: number;
  /** Playback rate for the rest of the slot. */
  speed: number;
  /** Seconds the spotlight stays on, from the start of the step. */
  spotlight: number;
}

/**
 * How one action fills its narration slot: hold on the control, perform the action, then leave the result on
 * screen. `actSeconds` is the recorded length from the start of the clip to the action being finished.
 */
export function planAction(slotSeconds: number, actSeconds: number): ActionPlan {
  const hold = Math.min(MAX_HOLD_SECONDS, Math.max(0, slotSeconds - actSeconds - MIN_RESULT_SECONDS));
  // Only ever speeds up, and only when the action would otherwise be cut off by the next step.
  const room = Math.max(slotSeconds * 0.5, slotSeconds - MIN_RESULT_SECONDS);
  const speed = Math.max(1, actSeconds / room);
  return { hold, speed, spotlight: Math.min(slotSeconds, hold + actSeconds / speed + 0.25) };
}

/** Recorded seconds from the start of an action's clip until it was finished; undefined when not recorded. */
function actSeconds(stepId: string, stepMs: RecordingTimings['stepMs'], stepEndMs: RecordingTimings['stepEndMs']): number | undefined {
  const end = stepEndMs?.[stepId];
  const start = stepMs[stepId];
  return end === undefined || start === undefined ? undefined : ACTION_LEAD_SECONDS + Math.max(0, end - start) / 1000;
}

/** The schedule's steps with each spotlight limited to the time before and during the action. */
export function withSpotlights(
  steps: PageTimingSchedule['stepTimings'],
  t: Pick<RecordingTimings, 'stepMs' | 'stepEndMs'>,
  fps: number,
): PageTimingSchedule['stepTimings'] {
  return steps.map((s) => {
    const act = actSeconds(s.stepId, t.stepMs, t.stepEndMs);
    if (!s.anchor || act === undefined) return s;
    return { ...s, spotlightFrames: Math.round(planAction(s.durationFrames / fps, act).spotlight * fps) };
  });
}

export function planScreenSegments(
  schedule: PageTimingSchedule,
  stepMs: RecordingTimings['stepMs'],
  actionStepIds: ReadonlySet<string>,
  fps: number,
  /** Seconds the video clock lags the step clock (see videoClockOffset). */
  offsetSec = 0,
  /** Length of the recording; segments never start past its last frame. */
  videoSeconds = Infinity,
  /** No segment starts before this second of the recording (the end of the sync marker flash). */
  notBefore = 0,
  /** When each action finished. With it, actions get a hold before them and are never cut short. */
  stepEndMs: RecordingTimings['stepEndMs'] = undefined,
): ScreenSegment[] {
  const timed = schedule.stepTimings.filter((s) => stepMs[s.stepId] !== undefined);
  if (timed.length === 0) return [];

  const segs: ScreenSegment[] = [];
  const at = (stepId: string) => stepMs[stepId] / 1000 - offsetSec;
  const startOf = (stepId: string) => {
    const lead = actionStepIds.has(stepId) ? ACTION_LEAD_SECONDS : ASSERTION_LEAD_SECONDS;
    const wanted = Math.max(notBefore, stepMs[stepId] / 1000 - offsetSec - lead);
    return Math.min(Math.max(0, wanted), Math.max(0, videoSeconds - 0.2));
  };

  // Frames not covered by a step (lead-in, steps with no recorded time) show the nearest timed step's frame.
  let cursor = 0; // frames laid down so far
  let lastSrc = startOf(timed[0].stepId);
  // Time no step covers holds the picture where the last one ended; before the first step there is only its opening frame.
  const fill = (frames: number) => {
    const last = segs[segs.length - 1];
    if (last && !last.freeze) last.duration += frames / fps;
    else segs.push({ srcStart: lastSrc, duration: frames / fps, freeze: true });
  };
  for (const t of schedule.stepTimings) {
    const gap = t.startFrame - cursor;
    if (gap > 0) {
      fill(gap);
      cursor += gap;
    }
    if (stepMs[t.stepId] !== undefined) lastSrc = startOf(t.stepId);
    // Play only until the next recorded step happens (the spec moves on within a second or two, while
    // the narration for this step may last many seconds): the rest holds the last frame.
    const next = schedule.stepTimings.slice(schedule.stepTimings.indexOf(t) + 1).find((n) => stepMs[n.stepId] !== undefined);
    const play =
      stepMs[t.stepId] !== undefined && next ? Math.max(0.2, at(next.stepId) - 0.1 - lastSrc) : undefined;
    const slot = t.durationFrames / fps;
    const act = actionStepIds.has(t.stepId) ? actSeconds(t.stepId, stepMs, stepEndMs) : undefined;
    if (act === undefined && play !== undefined && next && play > ASSERTION_LEAD_SECONDS + ASSERTION_SETTLE_SECONDS) {
      // The result is what the narration talks about, so it stays on screen. What the spec did afterwards (close the message,
      // scroll) belongs to the next step: it is shown at the end of the slot when it is short, and cut when it is a wait.
      const shown = ASSERTION_LEAD_SECONDS + ASSERTION_SETTLE_SECONDS;
      const bridge = startOf(next.stepId) - lastSrc - shown;
      const bridgeFrames = bridge > 0 && bridge <= Math.min(MAX_BRIDGE_SECONDS, slot / 3) ? Math.round(bridge * fps) : 0;
      segs.push({ srcStart: lastSrc, duration: (t.durationFrames - bridgeFrames) / fps, freeze: false, play: shown });
      if (bridgeFrames > 0) segs.push({ srcStart: lastSrc + shown, duration: bridgeFrames / fps, freeze: false });
    } else if (act === undefined) {
      segs.push({ srcStart: lastSrc, duration: slot, freeze: stepMs[t.stepId] === undefined, play });
    } else {
      const { hold, speed } = planAction(slot, act);
      // Whole frames, so the two parts still add up to the step's slot.
      const holdFrames = Math.round(hold * fps);
      if (holdFrames > 0) segs.push({ srcStart: lastSrc, duration: holdFrames / fps, freeze: true });
      segs.push({ srcStart: lastSrc, duration: (t.durationFrames - holdFrames) / fps, freeze: false, play, speed });
    }
    cursor += t.durationFrames;
  }
  const tail = schedule.totalFrames - cursor;
  if (tail > 0) fill(tail);
  return segs;
}

/** The ffmpeg filter graph that cuts, pads and joins the segments, then overlays the transparent layer. */
export function buildScreenFilter(
  segments: ScreenSegment[],
  fps: number,
  width: number,
  height: number,
  crop?: { width: number; height: number } | null,
): string {
  // Playwright records the viewport in the corner of a larger canvas; keep only the viewport.
  const cropFilter = crop ? `crop=${crop.width}:${crop.height}:0:0,` : '';
  const parts = segments.map((s, i) => {
    const speed = s.speed ?? 1;
    // A held picture is one frame, taken from a window wider than the recording's own frame spacing: a window of one output frame
    // can fall between two recorded frames, and the segment would vanish and pull everything after it forward.
    const end = s.freeze ? s.srcStart + 0.5 : s.srcStart + Math.min(s.duration * speed, s.play ?? Infinity);
    const pts = speed === 1 ? 'PTS-STARTPTS' : `(PTS-STARTPTS)/${speed.toFixed(4)}`;
    return (
      `[0:v]trim=start=${s.srcStart.toFixed(3)}:end=${end.toFixed(3)},${s.freeze ? 'trim=end_frame=1,' : ''}setpts=${pts},${cropFilter}` +
      `fps=${fps},scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=0x0f172a,setsar=1,` +
      `tpad=stop_mode=clone:stop_duration=${s.duration.toFixed(3)},trim=duration=${s.duration.toFixed(3)},` +
      `setpts=PTS-STARTPTS[s${i}]`
    );
  });
  const concat = `${segments.map((_, i) => `[s${i}]`).join('')}concat=n=${segments.length}:v=1:a=0[screen]`;
  const overlay = `[screen][1:v]overlay=format=auto:shortest=1,format=yuv420p[out]`;
  return [...parts, concat, overlay].join(';');
}

export interface ComposeScreenOptions {
  source: string;
  overlay: string;
  outputFile: string;
  segments: ScreenSegment[];
  fps: number;
  width: number;
  height: number;
  /** The recorded viewport, cropped out of the video canvas before scaling. */
  crop?: { width: number; height: number } | null;
  crf: number;
  x264Preset: string;
}

export async function composeScreenLayer(o: ComposeScreenOptions): Promise<void> {
  const script = `${o.outputFile}.filter.txt`;
  await fs.writeFile(script, buildScreenFilter(o.segments, o.fps, o.width, o.height, o.crop), 'utf8');
  try {
    await execa(
      'ffmpeg',
      [
        '-y', '-i', path.resolve(o.source),
        '-c:v', 'libvpx-vp9', '-i', path.resolve(o.overlay),
        '-filter_complex_script', script,
        '-map', '[out]',
        '-c:v', 'libx264', '-crf', String(o.crf), '-preset', o.x264Preset,
        '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-r', String(o.fps),
        path.resolve(o.outputFile),
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
  } catch (err) {
    const e = err as { stderr?: string; message: string };
    throw new Error(`screen layer compose failed: ${e.message}\n${(e.stderr ?? '').split('\n').slice(-12).join('\n')}`);
  } finally {
    await fs.remove(script).catch(() => {});
  }
  const { stdout } = await execa('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=nb_frames', '-of', 'csv=p=0', path.resolve(o.outputFile)]);
  const want = Math.round(o.segments.reduce((n, s) => n + s.duration, 0) * o.fps);
  // The narration is mixed by the clock, so a lost picture would put every later step out of step with the voice.
  if (Math.abs(Number(stdout.trim()) - want) > 3) throw new Error(`screen layer lost frames: ${stdout.trim()} of ${want} in ${o.outputFile}`);
}

/**
 * True when nothing is ever drawn in the recording after `from` seconds: every sampled frame is one flat
 * colour. A page that failed to load records as a full-length video of nothing, which looks like success.
 */
export async function isBlankRecording(
  file: string,
  viewport: { width: number; height: number } | null,
  from = 0,
): Promise<boolean> {
  const w = 64;
  const h = 36;
  const crop = viewport ? `crop=${viewport.width}:${viewport.height}:0:0,` : '';
  const { stdout } = await execa(
    'ffmpeg',
    ['-v', 'error', '-ss', String(from), '-i', file, '-vf', `${crop}fps=1,scale=${w}:${h}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
    { encoding: 'buffer' },
  );
  const buf = stdout as unknown as Uint8Array;
  for (let i = 0; (i + 1) * w * h <= buf.length; i++) {
    const f = buf.subarray(i * w * h, (i + 1) * w * h);
    let min = 255;
    let max = 0;
    for (const v of f) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
    if (max - min > 24) return false;
  }
  return true;
}
