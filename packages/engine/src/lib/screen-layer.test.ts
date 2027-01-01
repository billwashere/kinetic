import { describe, it, expect } from 'vitest';
import { planScreenSegments, buildScreenFilter, ACTION_LEAD_SECONDS } from './screen-layer';
import type { PageTimingSchedule } from './timing-schedule';

const FPS = 30;
const schedule: PageTimingSchedule = {
  leadInFrames: 30,
  leadOutFrames: 60,
  totalFrames: 30 + 90 + 60 + 60,
  subtitles: [],
  stepTimings: [
    { stepId: 'loaded', anchor: null, startFrame: 30, durationFrames: 90 },
    { stepId: 'click', anchor: { x: 1, y: 2, width: 3, height: 4 }, startFrame: 120, durationFrames: 60 },
  ],
};

describe('planScreenSegments', () => {
  const segs = planScreenSegments(schedule, { loaded: 25_000, click: 27_000 }, new Set(['click']), FPS);

  it('covers the whole video with no gaps', () => {
    expect(segs.reduce((n, s) => n + s.duration, 0)).toBeCloseTo(schedule.totalFrames / FPS, 5);
  });
  it('freezes the lead-in on the first step and starts actions before the click', () => {
    expect(segs[0]).toMatchObject({ freeze: true, duration: 1 });
    expect(segs[0].srcStart).toBeCloseTo(24.7, 5);
    expect(segs[3].srcStart).toBeCloseTo(27 - ACTION_LEAD_SECONDS, 5);
  });
  it('ends on the last result, never on the frame before it', () => {
    const last = segs[segs.length - 1];
    expect(last).toMatchObject({ freeze: false });
    expect(last.duration).toBeCloseTo((60 + 60) / FPS, 5);
  });
  it('returns nothing when no step has a recorded time', () => {
    expect(planScreenSegments(schedule, {}, new Set(), FPS)).toEqual([]);
  });
  it('holds an untimed step on the previous frame instead of dropping its slot', () => {
    const s = planScreenSegments(schedule, { loaded: 25_000 }, new Set(), FPS);
    expect(s.reduce((n, x) => n + x.duration, 0)).toBeCloseTo(schedule.totalFrames / FPS, 5);
    expect(s[2].freeze).toBe(true);
  });
});

describe('buildScreenFilter', () => {
  it('joins every segment and overlays the transparent layer', () => {
    const f = buildScreenFilter([{ srcStart: 1, duration: 2, freeze: false }, { srcStart: 3, duration: 1, freeze: true }], FPS, 1920, 1080);
    expect(f).toContain('[s0][s1]concat=n=2');
    expect(f).toContain('[screen][1:v]overlay');
    // One frame from a window wide enough to hold one, whatever the recording's frame rate.
    expect(f).toContain('trim=start=3.000:end=3.500,trim=end_frame=1');
  });
});

import { plainText } from './timing-schedule';
describe('plainText', () => {
  it('strips Markdown markers from subtitle text', () => {
    expect(plainText('Select **Next week** (the `right` arrow), see [docs](http://x).')).toBe(
      'Select Next week (the right arrow), see docs.',
    );
  });
});

import { videoClockOffset } from './screen-layer';
describe('video clock offset', () => {
  it('is the gap between the step clock and the video length at the end', () => {
    expect(videoClockOffset({ endMs: 10_000, videoSeconds: 7.6 })).toBeCloseTo(2.4);
    expect(videoClockOffset({ endMs: 10_000 })).toBe(0);
    expect(videoClockOffset({ syncMs: 5_000, videoSyncSeconds: 6.1, endMs: 1, videoSeconds: 99 })).toBeCloseTo(-1.1);
  });
  it('shifts step times and never starts past the last frame', () => {
    const sched: PageTimingSchedule = { leadInFrames: 0, leadOutFrames: 0, totalFrames: 30, subtitles: [], stepTimings: [{ stepId: 'a', anchor: null, startFrame: 0, durationFrames: 30 }] };
    const [seg] = planScreenSegments(sched, { a: 9_000 }, new Set(), 30, 2.4, 7.6);
    expect(seg.srcStart).toBeCloseTo(6.3, 5);
    const [late] = planScreenSegments(sched, { a: 99_000 }, new Set(), 30, 0, 7.6);
    expect(late.srcStart).toBeCloseTo(7.4, 5);
  });
});

import { buildNarrationFilter } from './narration';
describe('buildNarrationFilter', () => {
  it('delays each clip to its start and mixes them', () => {
    const f = buildNarrationFilter([{ file: 'a.mp3', startSeconds: 4 }, { file: 'b.mp3', startSeconds: 11.25 }], false);
    expect(f).toContain('[1:a]adelay=4000:all=1[n0]');
    expect(f).toContain('[2:a]adelay=11250:all=1[n1]');
    expect(f).toContain('[n0][n1]amix=inputs=2:normalize=0');
    expect(f).toContain(',apad[a]');
  });
  it('keeps music already on the video', () => {
    expect(buildNarrationFilter([{ file: 'a.mp3', startSeconds: 0 }], true)).toContain('[0:a][n0]amix=inputs=2');
  });
});

describe('planScreenSegments play window', () => {
  const sched: PageTimingSchedule = {
    leadInFrames: 0, leadOutFrames: 0, totalFrames: 30 * 10,
    subtitles: [],
    stepTimings: [
      { stepId: 'a', anchor: null, startFrame: 0, durationFrames: 30 * 7 },
      { stepId: 'b', anchor: { x: 1, y: 1, width: 1, height: 1 }, startFrame: 30 * 7, durationFrames: 30 * 3 },
    ],
  };
  it('stops a long narration at the next step instead of playing on into the next page', () => {
    const [a, b] = planScreenSegments(sched, { a: 10_000, b: 10_400 }, new Set(['b']), 30);
    expect(a.duration).toBeCloseTo(7);
    expect(a.play).toBeCloseTo(10.4 - 0.1 - (10 - 0.3), 5);
    expect(b.play).toBeUndefined();
  });
  it('keeps the result on screen while it is explained, then shows the short way to the next step', () => {
    const [hold, bridge, b] = planScreenSegments(sched, { a: 10_000, b: 12_800 }, new Set(['b']), 30);
    expect(hold.play).toBeCloseTo(0.65);
    expect(bridge.srcStart).toBeCloseTo(10.35);
    expect(bridge.srcStart + bridge.duration).toBeCloseTo(b.srcStart, 1);
    expect(hold.duration + bridge.duration).toBeCloseTo(7);
  });
  it('cuts a long wait after a result instead of showing it', () => {
    const segs = planScreenSegments(sched, { a: 10_000, b: 30_000 }, new Set(['b']), 30);
    expect(segs).toHaveLength(2);
    expect(segs[0]).toMatchObject({ duration: 7 });
  });
  it('uses only the play window in the filter', () => {
    const f = buildScreenFilter([{ srcStart: 10, duration: 7, freeze: false, play: 0.8 }], 30, 1920, 1080);
    expect(f).toContain('trim=start=10.000:end=10.800');
    expect(f).toContain('tpad=stop_mode=clone:stop_duration=7.000');
  });
});

import { firstSafeSecond } from './screen-layer';
describe('sync marker never shown', () => {
  it('starts no clip before the end of the marker flash', () => {
    const sched: PageTimingSchedule = { leadInFrames: 0, leadOutFrames: 0, totalFrames: 60, subtitles: [], stepTimings: [{ stepId: 'a', anchor: null, startFrame: 0, durationFrames: 60 }] };
    const safe = firstSafeSecond({ videoSyncSeconds: 5 });
    expect(safe).toBeCloseTo(5.55);
    const [seg] = planScreenSegments(sched, { a: 5_700 }, new Set(['a']), 30, 0, 30, safe);
    expect(seg.srcStart).toBeGreaterThanOrEqual(5.55);
    expect(firstSafeSecond({})).toBe(0);
  });
});

import { planAction, withSpotlights, MIN_RESULT_SECONDS } from './screen-layer';
import { clampAnchor } from './doc-extractor';
describe('action presentation', () => {
  const sched: PageTimingSchedule = {
    leadInFrames: 0, leadOutFrames: 0, totalFrames: 240, subtitles: [],
    stepTimings: [
      { stepId: 'type', anchor: { x: 1, y: 1, width: 9, height: 9 }, startFrame: 0, durationFrames: 180 },
      { stepId: 'done', anchor: null, startFrame: 180, durationFrames: 60 },
    ],
  };
  it('holds on the control, then plays the action, and still fills the slot exactly', () => {
    const segs = planScreenSegments(sched, { type: 5000, done: 9000 }, new Set(['type']), 30, 0, 60, 0, { type: 6000 });
    expect(segs[0]).toMatchObject({ freeze: true, duration: 2 });
    expect(segs[1]).toMatchObject({ freeze: false, speed: 1, duration: 4 });
    expect(segs.reduce((n, s) => n + s.duration, 0)).toBeCloseTo(8);
  });
  it('speeds up an action longer than its narration instead of cutting it', () => {
    const { hold, speed } = planAction(4, 10);
    expect(hold).toBe(0);
    expect(10 / speed).toBeCloseTo(4 - MIN_RESULT_SECONDS);
    const f = buildScreenFilter([{ srcStart: 1, duration: 4, freeze: false, speed, play: 20 }], 30, 1920, 1080);
    expect(f).toContain('setpts=(PTS-STARTPTS)/4.0000');
    expect(f).toContain('trim=start=1.000:end=17.000');
  });
  it('lifts the spotlight once the action is done', () => {
    const [a, b] = withSpotlights(sched.stepTimings, { stepMs: { type: 5000, done: 9000 }, stepEndMs: { type: 5100 } }, 30);
    expect(a.spotlightFrames).toBeLessThan(a.durationFrames);
    expect(b.spotlightFrames).toBeUndefined();
  });
});

describe('clampAnchor', () => {
  const vp = { width: 1280, height: 720 };
  it('keeps a control that is on screen', () => {
    expect(clampAnchor({ x: 10, y: 10, width: 100, height: 30 }, vp)).toEqual({ x: 10, y: 10, width: 100, height: 30 });
  });
  it('cuts a box at the viewport edge', () => {
    expect(clampAnchor({ x: 1200, y: -10, width: 300, height: 40 }, vp)).toEqual({ x: 1200, y: 0, width: 80, height: 30 });
  });
  it('drops off-screen and page-sized boxes', () => {
    expect(clampAnchor({ x: 10, y: 900, width: 100, height: 30 }, vp)).toBeNull();
    expect(clampAnchor({ x: 0, y: 0, width: 1280, height: 2000 }, vp)).toBeNull();
  });
});
