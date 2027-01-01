import React, { useEffect, useRef, useState } from 'react';
import VideoTitleCard from './VideoTitleCard';

interface KineticPlayerProps {
  videoUrl: string | null | undefined;
  vttUrl?: string | null;
  /** Shown on a title card over the video until it first plays. */
  title?: string;
  /** BCP-47 locale code for the <track> srclang attribute */
  locale?: string;
  /** Steps with their start in the video: clickable markers that double as a transcript. */
  chapters?: { id: string; start: number; text: string; action: boolean }[];
  chaptersLabel?: string;
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/**
 * Video player with optional WebVTT caption support and an error fallback.
 * Returns null for videoless pages so the step list flows without an empty gap.
 */
export default function KineticPlayer({ videoUrl, vttUrl, title, locale = 'en', chapters = [], chaptersLabel = 'Steps in this video' }: KineticPlayerProps) {
  const [errored, setErrored] = useState(false);
  const [started, setStarted] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(-1);

  const seek = (start: number, play: boolean) => {
    const v = video.current;
    if (!v) return;
    const go = () => {
      v.currentTime = start;
      if (play) v.play().catch(() => undefined);
    };
    setStarted(true);
    // Setting currentTime before the length is known is dropped by some browsers.
    if (v.readyState >= 1) go();
    else {
      v.addEventListener('loadedmetadata', go, { once: true });
      v.load();
    }
  };

  // Links from guides and from the product: #watch opens the player, #watch-<step> opens it at that step.
  useEffect(() => {
    const open = () => {
      const m = /^#watch(?:-(.+))?$/.exec(decodeURIComponent(location.hash));
      if (!m || !videoUrl) return;
      box.current?.scrollIntoView({ block: 'start' });
      const at = m[1] && chapters.find((c) => c.id === m[1]);
      if (at) seek(at.start, false);
      video.current?.focus({ preventScroll: true });
    };
    open();
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, []);

  const onTime = () => {
    const t = (video.current?.currentTime ?? 0) + 0.05;
    let i = chapters.length - 1;
    while (i >= 0 && chapters[i].start > t) i--;
    setCurrent(i);
  };

  if (!videoUrl) return null;

  if (errored) {
    return (
      <div className="rounded-xl border border-slate-200 my-10 bg-slate-50 aspect-video flex flex-col items-center justify-center gap-3 text-slate-400">
        <svg className="w-12 h-12 opacity-40" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={1.5}
            d="M15.182 16.318A4.486 4.486 0 0012.016 15a4.486 4.486 0 00-3.198 1.318M21 12a9 9 0 11-18 0 9 9 0 0118 0zM9.75 9.75c0 .414-.168.75-.375.75S9 10.164 9 9.75 9.168 9 9.375 9s.375.336.375.75zm-.375 0h.008v.015h-.008V9.75zm5.625 0c0 .414-.168.75-.375.75s-.375-.336-.375-.75.168-.75.375-.75.375.336.375.75zm-.375 0h.008v.015h-.008V9.75z"
          />
        </svg>
        <p className="text-sm font-medium">Video not yet available</p>
        <p className="text-xs opacity-60">Run the pipeline to generate this video</p>
      </div>
    );
  }

  return (
    <div ref={box} id="watch" className="my-8 scroll-mt-24">
    <div className="rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-900 aspect-video relative">
      <video
        ref={video}
        className="w-full h-full object-cover"
        controls
        playsInline
        src={videoUrl}
        onPlay={() => setStarted(true)}
        onTimeUpdate={onTime}
        onError={() => setErrored(true)}
        preload="metadata"
      >
        {vttUrl && (
          <track
            kind="subtitles"
            src={vttUrl}
            srcLang={locale.split('-')[0]}
            label="Captions"
            default
          />
        )}
        Your browser does not support HTML video.
      </video>
      {title && !started && (
        <VideoTitleCard
          title={title}
          onPlay={() => {
            setStarted(true);
            video.current?.play().catch(() => undefined);
          }}
        />
      )}
    </div>
    {chapters.length > 0 && (
      <details className="mt-3 rounded-xl border border-slate-200 dark:border-slate-800" open>
        <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-slate-900 dark:text-slate-100 k-focus rounded-xl">
          {chaptersLabel}
        </summary>
        <ol className="max-h-72 list-none overflow-y-auto border-t border-slate-200 p-2 dark:border-slate-800" data-testid="chapters">
          {chapters.map((c, i) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => seek(c.start, true)}
                aria-current={i === current ? 'step' : undefined}
                className={
                  'flex w-full items-baseline gap-3 rounded-md px-2 py-1.5 text-start text-sm k-focus ' +
                  (i === current
                    ? 'bg-slate-100 font-medium text-slate-900 dark:bg-slate-800 dark:text-white'
                    : 'text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-900')
                }
              >
                <span className="w-10 shrink-0 tabular-nums k-text-primary">{clock(c.start)}</span>
                <span>{c.text}</span>
              </button>
            </li>
          ))}
        </ol>
      </details>
    )}
    </div>
  );
}
