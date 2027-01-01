import React, { useEffect, useRef, useState } from 'react';
import VideoTitleCard from './VideoTitleCard';

interface Item {
  ref: string;
  kind: 'guide' | 'procedure';
  title: string;
  summary: string;
  url: string;
  videoUrl: string | null;
  vttUrl: string | null;
  /** Who does this part of the journey. */
  role: string | null;
  /** A side branch: playable, but skipped when the playlist runs on. */
  optional: boolean;
}

interface Labels {
  upNext: string;
  markDone: string;
  previous: string;
  next: string;
  done: string;
  openGuide: string;
  openWalkthrough: string;
  autoplay: string;
  resetProgress: string;
  video: string;
  kindGuide: string;
  kindWalkthrough: string;
  optional: string;
}

interface Props {
  playlistId: string;
  items: Item[];
  locale: string;
  labels: Labels;
}

/**
 * Plays a playlist in order: walkthrough videos play in place (and can run on into the next one),
 * guides show their summary and a link. Progress lives in localStorage only, per playlist, so it
 * needs no server and works in the offline package.
 */
export default function PlaylistPlayer({ playlistId, items, locale, labels }: Props) {
  const key = `kinetic-playlist:${playlistId}`;
  const [index, setIndex] = useState(0);
  const [done, setDone] = useState<string[]>([]);
  const [autoplay, setAutoplay] = useState(true);
  const advancing = useRef(false);
  const [started, setStarted] = useState(false);
  const video = useRef<HTMLVideoElement>(null);

  // Restore progress and the position in the URL (#3 = third item) after hydration.
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? '{}');
      if (Array.isArray(saved.done)) setDone(saved.done.filter((r: unknown) => typeof r === 'string'));
      if (typeof saved.autoplay === 'boolean') setAutoplay(saved.autoplay);
      const fromHash = Number(location.hash.slice(1)) - 1;
      if (fromHash >= 0 && fromHash < items.length) setIndex(fromHash);
      else {
        const firstOpen = items.findIndex((i) => !i.optional && !(saved.done ?? []).includes(i.ref));
        if (firstOpen > 0) setIndex(firstOpen);
      }
    } catch {
      /* storage blocked or corrupt: start fresh */
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify({ done, autoplay }));
    } catch {
      /* storage blocked */
    }
  }, [done, autoplay]);

  useEffect(() => {
    history.replaceState(null, '', `#${index + 1}`);
    setStarted(false);
    if (advancing.current) {
      advancing.current = false;
      video.current?.play().catch(() => undefined);
    }
  }, [index]);

  const current = items[index];
  const markDone = (ref: string) => setDone((d) => (d.includes(ref) ? d : [...d, ref]));
  const go = (i: number, play = false) => {
    if (i < 0 || i >= items.length) return;
    advancing.current = play;
    setIndex(i);
  };
  const finish = () => {
    markDone(current.ref);
    const next = items.findIndex((i, n) => n > index && !i.optional);
    go(next, autoplay);
  };
  // Progress counts the main sequence; optional branches are extra.
  const main = items.filter((i) => !i.optional);
  const count = main.filter((i) => done.includes(i.ref)).length;
  const btn =
    'rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-100 dark:hover:bg-slate-800 k-focus';

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <section aria-live="polite" aria-label={current.title}>
        {current.videoUrl ? (
          <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-slate-900 aspect-video dark:border-slate-800">
            <video
              key={current.ref}
              ref={video}
              className="h-full w-full object-cover"
              controls
              playsInline
              preload="metadata"
              src={current.videoUrl}
              onPlay={() => setStarted(true)}
              onEnded={finish}
            >
              {current.vttUrl && <track kind="subtitles" src={current.vttUrl} srcLang={locale.split('-')[0]} label="Captions" default />}
            </video>
            {!started && (
              <VideoTitleCard
                title={current.title}
                eyebrow={`${index + 1} / ${items.length}`}
                onPlay={() => {
                  setStarted(true);
                  video.current?.play().catch(() => undefined);
                }}
              />
            )}
          </div>
        ) : (
          <div className="flex aspect-video flex-col justify-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-8 dark:border-slate-800 dark:bg-slate-900">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
              {index + 1} / {items.length}
            </p>
            <h2 className="text-2xl font-semibold text-slate-900 dark:text-white">{current.title}</h2>
            {current.summary && <p className="max-w-prose text-slate-700 dark:text-slate-300">{current.summary}</p>}
          </div>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {current.videoUrl ? (
            <h2 className="me-auto text-lg font-semibold text-slate-900 dark:text-white">{current.title}</h2>
          ) : (
            <span className="me-auto" />
          )}
          <a href={current.url} className="text-sm font-medium k-text-primary underline-offset-2 hover:underline k-focus">
            {current.kind === 'guide' ? labels.openGuide : labels.openWalkthrough}
          </a>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button type="button" className={btn} onClick={() => go(index - 1)} disabled={index === 0}>
            {labels.previous}
          </button>
          <button type="button" className={btn} onClick={finish} disabled={index === items.length - 1 && done.includes(current.ref)}>
            {labels.markDone}
          </button>
          <button type="button" className={btn} onClick={() => go(index + 1)} disabled={index === items.length - 1}>
            {labels.next}
          </button>
          <label className="ms-auto flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
            <input type="checkbox" checked={autoplay} onChange={(e) => setAutoplay(e.target.checked)} />
            {labels.autoplay}
          </label>
        </div>
      </section>

      <nav aria-label={labels.upNext}>
        <div className="mb-2 flex items-baseline justify-between">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{labels.upNext}</h2>
          <span className="text-xs text-slate-600 dark:text-slate-400">
            {count} / {main.length} {labels.done}
          </span>
        </div>
        <div
          className="mb-3 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={main.length}
          aria-valuenow={count}
          aria-label={`${count} / ${main.length} ${labels.done}`}
        >
          <div className="h-full k-bg-primary" style={{ width: `${(count / main.length) * 100}%` }} />
        </div>
        <ol className="space-y-1">
          {items.map((it, i) => {
            const isDone = done.includes(it.ref);
            return (
              <li key={it.ref + i}>
                <button
                  type="button"
                  onClick={() => go(i)}
                  aria-current={i === index ? 'true' : undefined}
                  className={
                    'flex w-full items-start gap-3 rounded-md px-2 py-2 text-start text-sm k-focus ' +
                    (i === index
                      ? 'bg-slate-100 font-semibold text-slate-900 dark:bg-slate-800 dark:text-white'
                      : 'text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-900')
                  }
                >
                  <span
                    aria-hidden="true"
                    className={
                      'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[11px] ' +
                      (isDone ? 'k-bg-primary border-transparent text-white' : 'border-slate-400 text-slate-600 dark:text-slate-400')
                    }
                  >
                    {isDone ? '✓' : i + 1}
                  </span>
                  <span>
                    {it.title}
                    <span className="block text-xs font-normal text-slate-600 dark:text-slate-400">
                      {it.videoUrl ? labels.video : it.kind === 'guide' ? labels.kindGuide : labels.kindWalkthrough}
                      {it.role ? ` · ${it.role}` : ''}
                      {it.optional ? ` · ${labels.optional}` : ''}
                      {isDone ? ` · ${labels.done}` : ''}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
        {count > 0 && (
          <button type="button" className="mt-3 text-xs text-slate-600 underline dark:text-slate-400 k-focus" onClick={() => setDone([])}>
            {labels.resetProgress}
          </button>
        )}
      </nav>
    </div>
  );
}
