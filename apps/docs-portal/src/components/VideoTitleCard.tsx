import React from 'react';

interface VideoTitleCardProps {
  title: string;
  /** Small line above the title, e.g. "3 / 7" in a playlist. */
  eyebrow?: string;
  onPlay: () => void;
}

/**
 * Title card laid over a video until it first plays. A rendered video's first frame is often a
 * blank white page, which is what the browser shows as the poster; this replaces that with the
 * page title and a play button. Purely client-side, so it works for every existing render and in
 * the offline package.
 */
export default function VideoTitleCard({ title, eyebrow, onPlay }: VideoTitleCardProps) {
  return (
    <button
      type="button"
      onClick={onPlay}
      aria-label={title}
      className="group absolute inset-0 flex flex-col items-center justify-center gap-5 bg-gradient-to-br from-slate-900 via-slate-900 to-slate-800 p-8 text-center k-focus"
    >
      {eyebrow && (
        <span className="text-xs font-semibold uppercase tracking-widest text-slate-400">{eyebrow}</span>
      )}
      <span className="max-w-[85%] text-2xl font-bold leading-tight text-white sm:text-3xl">{title}</span>
      <span
        aria-hidden="true"
        className="flex h-16 w-16 items-center justify-center rounded-full k-bg-primary text-white shadow-lg transition-transform group-hover:scale-110"
      >
        <svg className="ms-1 h-7 w-7 rtl:-scale-x-100" viewBox="0 0 24 24" fill="currentColor">
          <path d="M8 5.14v13.72a1 1 0 001.5.86l11-6.86a1 1 0 000-1.72l-11-6.86A1 1 0 008 5.14z" />
        </svg>
      </span>
    </button>
  );
}
