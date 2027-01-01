import { describe, expect, it } from 'vitest';
import { splitCues, MAX_CUE_CHARS } from './cues';
import { generateWebVTT } from './vtt';

const cue = (text: string, startFrame = 30, durationFrames = 300) => ({ stepId: 's', text, startFrame, durationFrames });

describe('splitCues', () => {
  it('leaves a short cue alone', () => {
    const c = cue('Select Save.');
    expect(splitCues([c])).toEqual([c]);
  });

  it('splits long narration into readable parts that exactly cover the step', () => {
    const text = 'Open the week you worked, then choose the project you worked on. Enter the hours for each day, and check the total before you save it.';
    const parts = splitCues([cue(text)]);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.text.length <= MAX_CUE_CHARS)).toBe(true);
    expect(parts.map((p) => p.text).join(' ')).toBe(text);
    expect(parts[0].text.endsWith('.')).toBe(true); // broke at the sentence, not mid-phrase
    expect(parts[0].startFrame).toBe(30);
    parts.slice(1).forEach((p, i) => expect(p.startFrame).toBe(parts[i].startFrame + parts[i].durationFrames));
    expect(parts.reduce((n, p) => n + p.durationFrames, 0)).toBe(300);
  });

  it('copes with text that has no spaces', () => {
    expect(splitCues([cue('x'.repeat(200))]).map((p) => p.text.length)).toEqual([84, 84, 32]);
  });

  it('is what the WebVTT file shows', () => {
    const vtt = generateWebVTT([cue('word '.repeat(40).trim())], 30);
    expect(vtt.match(/-->/g)!.length).toBe(3);
  });
});
