import fs from 'fs-extra';
import path from 'path';
import { resolvePath } from '../engine/workspace-config';

const VERSION = process.env.DOCS_VERSION || 'v1.0';

export interface DocStep {
  /**
   * action     — UI interaction (click, fill). Generates TTS, subtitle, anchor highlight.
   * assertion  — Expected outcome check. Generates TTS and subtitle, no anchor.
   * note       — Display-only callout. Appears in the portal step list as an info box.
   *              Localized via textKey. NO TTS generated. NO subtitle. NO anchor.
   *              Use for: "Note: This step requires admin permissions."
   * comment    — Internal author annotation. NEVER serialized — stripped by flushDocs()
   *              before the skeleton is written. The comment text is inline (not a textKey)
   *              and is never localized. Use instead of JSON comments (JSON has none)
   *              or when you want the note attached to a specific step for traceability.
   *              Example: store.recordComment('page', 'TODO: update once V2 ships')
   */
  type: 'action' | 'assertion' | 'note' | 'comment';
  stepId: string;
  /** Present for action / assertion / note. Absent for comment. */
  textKey?: string;
  /** Present for comment only — inline text that is never localized or serialized. */
  comment?: string;
  anchor?: { x: number; y: number; width: number; height: number } | null;
}

export interface DocPage {
  pageId: string;
  steps: DocStep[];
  /**
   * When true, the assemble script skips video rendering for this page entirely.
   * The Astro portal renders the page with written instructions only — no video player.
   */
  videoless?: boolean;
  /**
   * Diátaxis quadrant. Test-derived pages are procedures, so the default (omitted) is a how-to guide;
   * mark a learning-oriented walkthrough as 'tutorial'.
   */
  diataxis?: 'tutorial';
}

/** How one recorded page lines up with its screen recording. Written next to the video, not in the skeleton. */
export interface RecordingTimings {
  /** Viewport the anchors were measured in. */
  viewport: { width: number; height: number } | null;
  /** Milliseconds from page creation to each step (action: just before the click; assertion: once it held). */
  stepMs: Record<string, number>;
  /** Milliseconds from page creation to an action having finished (typing done, click returned). */
  stepEndMs?: Record<string, number>;
  /** Milliseconds from page creation to the page closing (the recording ends then). */
  endMs?: number;
  /** Length of the saved video in seconds. With endMs this tells how far the video clock lags the step clock. */
  videoSeconds?: number;
  /** Milliseconds from page creation to the sync marker flash (see waitForSettled). */
  syncMs?: number;
  /** Where the marker flash appears in the saved video, in seconds. Exact clock alignment when both are set. */
  videoSyncSeconds?: number;
}

export class DocStore {
  private pages: Record<string, DocPage> = {};
  private started: Record<string, number> = {};
  private timings: Record<string, RecordingTimings> = {};
  private videos: Record<string, { saveAs(p: string): Promise<void> }> = {};
  private commentCounter = 0;

  page(pageId: string, options: { videoless?: boolean; diataxis?: 'how-to' | 'tutorial' } = {}): void {
    this.started[pageId] = Date.now();
    this.timings[pageId] = { viewport: null, stepMs: {} };
    this.pages[pageId] = {
      pageId,
      steps: [],
      ...(options.videoless ? { videoless: true } : {}),
      // Only non-default values are serialised so existing skeletons stay byte-identical.
      ...(options.diataxis === 'tutorial' ? { diataxis: 'tutorial' as const } : {}),
    };
  }

  /** Marks `stepId` as happening now, relative to when the page was created (for the screen recording). */
  markTime(pageId: string, stepId: string): void {
    const t0 = this.started[pageId];
    if (t0 !== undefined) this.timings[pageId].stepMs[stepId] = Date.now() - t0;
  }

  /** Marks the action `stepId` as finished now. */
  markEnd(pageId: string, stepId: string): void {
    const t0 = this.started[pageId];
    if (t0 !== undefined) (this.timings[pageId].stepEndMs ??= {})[stepId] = Date.now() - t0;
  }

  /** Remembers the page's video and viewport so flushDocs() can save them next to the skeleton. */
  attachPage(pageId: string, page: any): void {
    if (this.videos[pageId] || !this.timings[pageId]) return;
    const video = page.video?.();
    if (video) this.videos[pageId] = video;
    this.timings[pageId].viewport = page.viewportSize?.() ?? null;
    const flashed = syncFlashes.get(page);
    if (flashed !== undefined) this.timings[pageId].syncMs = flashed - this.started[pageId];
    page.once?.('close', () => {
      this.timings[pageId].endMs = Date.now() - this.started[pageId];
    });
  }

  getTimings(): Record<string, RecordingTimings> {
    return this.timings;
  }

  getVideos(): Record<string, { saveAs(p: string): Promise<void> }> {
    return this.videos;
  }

  recordStep(pageId: string, stepId: string, textKey: string, anchor: DocStep['anchor']): void {
    this.pages[pageId].steps.push({ type: 'action', stepId, textKey, anchor });
  }

  recordAssertion(pageId: string, stepId: string, textKey: string): void {
    this.pages[pageId].steps.push({ type: 'assertion', stepId, textKey });
  }

  /**
   * Records a display-only note that appears in the portal as an info callout.
   * The note is localized via textKey — add its value to each locale file.
   * No TTS is generated; the note is never spoken or shown as a subtitle.
   */
  recordNote(pageId: string, stepId: string, textKey: string): void {
    this.pages[pageId].steps.push({ type: 'note', stepId, textKey });
  }

  /**
   * Records an internal author comment attached to this page's workflow.
   * Comments are stripped by flushDocs() and never appear in any output.
   * Use instead of JSON comments (JSON has no comment syntax) or when you
   * want the note positioned next to a specific step for context.
   *
   * @param text  Freeform text — not a locale key, never localized.
   */
  recordComment(pageId: string, text: string): void {
    // ephemeral ID — stripped before serialization, only needs to be unique in memory
    const stepId = `__comment_${++this.commentCounter}`;
    this.pages[pageId].steps.push({ type: 'comment', stepId, comment: text });
  }

  getPages(): DocPage[] {
    return Object.values(this.pages);
  }

  reset(): void {
    this.pages = {};
    this.commentCounter = 0;
  }
}

// ─── Loading state ────────────────────────────────────────────────────────────

/** CSS selector for "this part of the page is still loading". Override with KINETIC_LOADING_SELECTOR. */
const LOADING_SELECTOR = process.env.KINETIC_LOADING_SELECTOR ?? '.animate-pulse, [aria-busy="true"]';

/** When each page last showed the sync marker (wall clock ms). */
const syncFlashes = new WeakMap<object, number>();

/**
 * Flashes a full-screen magenta frame once per page so assemble can find the exact moment in the
 * screen recording. The recording's clock starts at its first painted frame, not at page creation, so
 * step timestamps cannot be matched to it by arithmetic alone. Runs only after the page has settled,
 * before any step is recorded, so the flash is never inside a cut.
 */
async function flashSyncMarker(page: any): Promise<void> {
  if (syncFlashes.has(page)) return;
  try {
    syncFlashes.set(page, Date.now());
    await page.evaluate(() => {
      const d = document.createElement('div');
      d.id = '__kinetic_sync';
      d.style.cssText = 'position:fixed;inset:0;background:#ff00ff;z-index:2147483647';
      document.body.appendChild(d);
    });
    await page.waitForTimeout(400);
    await page.evaluate(() => document.getElementById('__kinetic_sync')?.remove());
    await page.waitForTimeout(400);
  } catch {
    /* the marker is an aid; a page that cannot show it falls back to end-of-video alignment */
  }
}

/**
 * Waits until nothing on the page is in a loading state (skeletons, aria-busy), for two checks in a
 * row so a skeleton that is about to be replaced does not slip through. Never throws: a page that
 * never settles is recorded as it is rather than failing the spec.
 */
export async function waitForSettled(page: any, timeoutMs = Number(process.env.KINETIC_EXPECT_TIMEOUT) || 5000): Promise<void> {
  const idle = () =>
    page.waitForFunction((sel: string) => !document.querySelector(sel), LOADING_SELECTOR, { timeout: timeoutMs });
  try {
    await idle();
    await page.waitForTimeout(300);
    await idle();
    await flashSyncMarker(page);
  } catch {
    /* still loading after the timeout: record the page anyway */
  }
}

/**
 * The element's box once it has stopped moving. Pages keep laying out after they look loaded (stat cards and
 * toolbars appearing push content down), and the video shows the highlight for a second or more before the
 * click, so the box must hold still for at least that long or the spotlight lands on the wrong element.
 */
export async function stableBox(
  locator: any,
  page: any,
  quietMs = Number(process.env.KINETIC_STABLE_MS) || 1300,
  timeoutMs = Number(process.env.KINETIC_EXPECT_TIMEOUT) || 5000,
): Promise<{ x: number; y: number; width: number; height: number } | null> {
  const same = (a: any, b: any) =>
    !!a && !!b && ['x', 'y', 'width', 'height'].every((k) => Math.abs(a[k] - b[k]) < 1);
  const deadline = Date.now() + timeoutMs;
  let last = await locator.boundingBox();
  if (!last) return null; // off-screen or hidden: nothing to wait for
  let since = Date.now();
  while (Date.now() < deadline) {
    await page.waitForTimeout(100);
    const now = await locator.boundingBox();
    if (!now) return null;
    if (same(last, now)) {
      if (Date.now() - since >= quietMs) return now;
    } else {
      last = now;
      since = Date.now();
    }
  }
  return last;
}

// ─── Convenience wrappers ─────────────────────────────────────────────────────

/**
 * The part of `box` inside the viewport, or null when nothing useful is left: an element off-screen, or one
 * so large that a spotlight on it would highlight the page rather than a control.
 */
export function clampAnchor(
  box: { x: number; y: number; width: number; height: number } | null,
  viewport: { width: number; height: number } | null | undefined,
): { x: number; y: number; width: number; height: number } | null {
  if (!box || !viewport) return box;
  const x = Math.max(0, box.x);
  const y = Math.max(0, box.y);
  const width = Math.min(viewport.width, box.x + box.width) - x;
  const height = Math.min(viewport.height, box.y + box.height) - y;
  if (width < 4 || height < 4) return null;
  if (width * height > viewport.width * viewport.height * 0.6) return null;
  return { x, y, width, height };
}

/**
 * Playwright's recording has no mouse pointer. This draws one that follows the real mouse events, with a
 * ripple on press, so a viewer can see what is being clicked. Re-added after each full page load.
 */
async function ensureCursor(page: any): Promise<void> {
  if (process.env.KINETIC_CURSOR === '0') return;
  try {
    await page.evaluate(() => {
      if (document.getElementById('__kinetic_cursor')) return;
      const c = document.createElement('div');
      c.id = '__kinetic_cursor';
      c.setAttribute('aria-hidden', 'true');
      c.style.cssText = 'position:fixed;left:-60px;top:-60px;width:26px;height:26px;z-index:2147483646;pointer-events:none';
      c.innerHTML =
        '<svg width="26" height="26" viewBox="0 0 24 24"><path d="M4 2l15 11.5-6.6.9 3.8 7-2.9 1.5-3.7-7.1L4 20.5z" fill="#0f172a" stroke="#fff" stroke-width="1.6"/></svg>';
      document.documentElement.appendChild(c);
      const at = (e: MouseEvent) => {
        c.style.left = `${e.clientX - 4}px`;
        c.style.top = `${e.clientY - 2}px`;
      };
      document.addEventListener('mousemove', at, true);
      document.addEventListener(
        'mousedown',
        (e) => {
          at(e);
          const r = document.createElement('div');
          r.setAttribute('aria-hidden', 'true');
          r.style.cssText = `position:fixed;left:${e.clientX - 18}px;top:${e.clientY - 18}px;width:36px;height:36px;border-radius:50%;border:3px solid #3b82f6;z-index:2147483645;pointer-events:none`;
          document.documentElement.appendChild(r);
          r.animate([{ transform: 'scale(.3)', opacity: 1 }, { transform: 'scale(1.3)', opacity: 0 }], 450).onfinish = () => r.remove();
        },
        true,
      );
    });
  } catch {
    /* an aid: a page that refuses it is recorded without a pointer */
  }
}

const pointed = new WeakSet<object>();

/**
 * Records a step and performs it. `perform` is the whole visible action (a click, typing, a choice), so the
 * video knows when it started and when it was finished and never cuts it short.
 */
export async function docAction(
  store: DocStore,
  pageId: string,
  stepId: string,
  page: any,
  selector: string,
  textKey: string,
  perform: (locator: any) => Promise<unknown>,
): Promise<void> {
  await waitForSettled(page);
  const locator = page.locator(selector);
  await locator.waitFor({
    state: 'visible',
    timeout: Number(process.env.KINETIC_EXPECT_TIMEOUT) || 5000,
  });
  // A click scrolls its target into view by itself, but by then the box has been measured off-screen.
  await locator.scrollIntoViewIfNeeded?.();
  const box = await stableBox(locator, page);
  store.recordStep(pageId, stepId, textKey, clampAnchor(box, page.viewportSize?.()));
  store.attachPage(pageId, page);
  await ensureCursor(page);
  // A new page's mouse is in the top-left corner. Crossing a navigation bar from there opens hover menus over the
  // page, so the first move starts mid-screen.
  const view = page.viewportSize?.();
  if (box && view && !pointed.has(page)) await page.mouse.move(view.width / 2, view.height / 2);
  pointed.add(page);
  if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 20 });
  store.markTime(pageId, stepId);
  await perform(locator);
  store.markEnd(pageId, stepId);
}

/** A step that clicks `selector`. */
export async function docStep(
  store: DocStore,
  pageId: string,
  stepId: string,
  page: any,
  selector: string,
  textKey: string,
): Promise<void> {
  await docAction(store, pageId, stepId, page, selector, textKey, (l) => l.click());
}

/** A step that types `value` into `selector` at a readable pace, replacing what was there. */
export async function docFill(
  store: DocStore,
  pageId: string,
  stepId: string,
  page: any,
  selector: string,
  value: string,
  textKey: string,
): Promise<void> {
  await docAction(store, pageId, stepId, page, selector, textKey, async (l) => {
    await l.click();
    await l.selectText(); // not fill(''): a number field that is emptied may fall back to 0, and the value lands after it
    await l.pressSequentially(value, { delay: 60 });
  });
}

/** Longer than ASSERTION_SETTLE_SECONDS (screen-layer.ts), the moment the video stops on. */
const RESULT_PAUSE_MS = 600;

/** A step that chooses `option` (value or label) in the native list `selector`. */
export async function docSelect(
  store: DocStore,
  pageId: string,
  stepId: string,
  page: any,
  selector: string,
  option: string | { label: string } | { value: string },
  textKey: string,
): Promise<void> {
  await docAction(store, pageId, stepId, page, selector, textKey, (l) => l.selectOption(option));
}

export async function docAssert(
  store: DocStore,
  pageId: string,
  assertId: string,
  assertionFn: () => Promise<void>,
  textKey: string,
): Promise<void> {
  store.recordAssertion(pageId, assertId, textKey);
  await assertionFn();
  store.markTime(pageId, assertId);
  // The video holds on this result while it is explained, so it must be recorded before the spec closes a message or scrolls on.
  await new Promise((r) => setTimeout(r, RESULT_PAUSE_MS));
}

/**
 * Adds a display-only note to the page. Synchronous — no browser interaction.
 * Parallel to docStep/docAssert for readable spec files.
 */
export function docNote(store: DocStore, pageId: string, noteId: string, textKey: string): void {
  store.recordNote(pageId, noteId, textKey);
}

// ─── flushDocs ────────────────────────────────────────────────────────────────

export async function flushDocs(store: DocStore): Promise<void> {
  const outPath = path.join(
    resolvePath('generated', path.join(process.cwd(), 'generated')),
    VERSION,
    'extracted-skeleton.json',
  );
  await fs.ensureDir(path.dirname(outPath));

  let existing: DocPage[] = [];
  if (await fs.pathExists(outPath)) {
    existing = await fs.readJson(outPath);
  }

  // Strip comments before serialization — they are internal author annotations
  // and must never appear in any pipeline output.
  const incoming = store.getPages().map((page) => ({
    ...page,
    steps: page.steps.filter((s) => s.type !== 'comment'),
  }));

  const incomingIds = new Set(incoming.map((p) => p.pageId));
  const merged = [...existing.filter((p) => !incomingIds.has(p.pageId)), ...incoming];

  await fs.writeJson(outPath, merged, { spaces: 2 });

  // Screen recordings and their step timings go to the (gitignored) visual cache, where assemble.ts
  // finds them as <pageId>.webm + <pageId>.json. The skeleton stays free of timings so it does not churn.
  const cacheDir = path.join(
    resolvePath('public', path.join(process.cwd(), 'public')),
    'visual-cache',
    VERSION,
  );
  await fs.ensureDir(cacheDir);
  for (const [pageId, video] of Object.entries(store.getVideos())) {
    const webm = path.join(cacheDir, `${pageId}.webm`);
    await video.saveAs(webm);
    store.getTimings()[pageId].videoSeconds = await probeSeconds(webm);
    store.getTimings()[pageId].videoSyncSeconds = await findSyncMarker(webm, store.getTimings()[pageId].viewport);
    await fs.writeJson(path.join(cacheDir, `${pageId}.json`), store.getTimings()[pageId], {
      spaces: 2,
    });
  }
}

async function probeSeconds(file: string): Promise<number | undefined> {
  try {
    const { execa } = await import('execa');
    const { stdout } = await execa('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
    const n = parseFloat(stdout.trim());
    return Number.isFinite(n) ? n : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Seconds into the video of the first mostly-magenta frame (the sync marker), or undefined. Playwright
 * records the viewport in the corner of a larger canvas, so crop to the viewport first.
 */
export async function findSyncMarker(
  file: string,
  viewport: { width: number; height: number } | null = null,
): Promise<number | undefined> {
  try {
    const { execa } = await import('execa');
    const fps = 20;
    const w = 16;
    const h = 9;
    const { stdout } = await execa(
      'ffmpeg',
      ['-v', 'error', '-i', file, '-vf', `${viewport ? `crop=${viewport.width}:${viewport.height}:0:0,` : ''}fps=${fps},scale=${w}:${h}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
      { encoding: 'buffer' },
    );
    const frame = w * h * 3;
    const buf = stdout as unknown as Buffer;
    for (let i = 0; (i + 1) * frame <= buf.length; i++) {
      let magenta = 0;
      for (let p = 0; p < w * h; p++) {
        const o = i * frame + p * 3;
        if (buf[o] > 200 && buf[o + 1] < 80 && buf[o + 2] > 200) magenta++;
      }
      if (magenta > w * h * 0.8) return i / fps;
    }
  } catch {
    /* fall through */
  }
  return undefined;
}
