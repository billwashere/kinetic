/** Caption cues. Pure and dependency-free: the browser composition and the WebVTT writer share it. */

/** A single narration step rendered as a subtitle cue */
export interface SubtitleCue {
  stepId: string;
  /** Display text — the localized string from the audio manifest */
  text: string;
  /** Frame at which this cue becomes active (inclusive) */
  startFrame: number;
  /** Number of frames this cue is active */
  durationFrames: number;
}

/** About two caption lines. A narration sentence longer than this is shown in parts. */
export const MAX_CUE_CHARS = 84;

/** Packs words into chunks of at most `max` characters, preferring to break after punctuation. */
function chunk(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max + 1);
    // A sentence or clause end in the second half of the window reads better than a full line.
    const stops = [...window.matchAll(/[.!?;:,،؛。]\s/g)].map((m) => m.index! + 1).filter((i) => i >= max / 2);
    const space = window.lastIndexOf(' ');
    const cut = stops.length ? stops[stops.length - 1] : space > 0 ? space : max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Splits long cues into readable parts. A part's share of the step's time is its share of the characters,
 * which tracks speech closely; the parts exactly cover the original cue, so steps still line up.
 */
export function splitCues(cues: SubtitleCue[], max = MAX_CUE_CHARS): SubtitleCue[] {
  return cues.flatMap((cue) => {
    const parts = chunk(cue.text, max);
    if (parts.length <= 1 || cue.durationFrames < parts.length) return [cue];
    const total = parts.reduce((n, p) => n + p.length, 0);
    let chars = 0;
    return parts.map((text) => {
      const from = Math.round((chars / total) * cue.durationFrames);
      chars += text.length;
      const to = Math.round((chars / total) * cue.durationFrames);
      return { stepId: cue.stepId, text, startFrame: cue.startFrame + from, durationFrames: to - from };
    });
  });
}
