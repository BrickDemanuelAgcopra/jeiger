'use client';

/**
 * The 3D arena opening like a vault door (TASK-154, PRD §12 q1251).
 *
 * Two halves meet over the scene with the lock at the seam — the pick-window
 * ring's own shape. The lock turns, the halves slide apart, and the hands
 * rise out of the floor behind them (`hand-rig.ts`'s intro clip). It plays
 * once, when the arena mounts, and removes itself when the doors are open.
 *
 * Decoration only: `aria-hidden`, no pointer events, and never drawn under
 * reduced motion — the scene is simply there (WCAG 2.3.3). The durations are
 * the `--dur-*` tokens, so a reduced-motion preference the hook has not seen
 * yet still lands the doors open at once.
 */

import { useState } from 'react';

export function ArenaDoors({ reducedMotion }: { readonly reducedMotion: boolean }) {
  const [open, setOpen] = useState(false);
  if (reducedMotion || open) return null;

  return (
    <div
      aria-hidden
      data-slot="arena-doors"
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
    >
      <div className="absolute inset-y-0 left-0 w-1/2 animate-door-left border-r border-border-strong bg-surface" />
      <div
        className="absolute inset-y-0 right-0 w-1/2 animate-door-right border-l border-border-strong bg-surface"
        onAnimationEnd={() => setOpen(true)}
      />
      <div className="absolute left-1/2 top-1/2 size-24 -translate-x-1/2 -translate-y-1/2">
        <div className="size-full animate-door-lock rounded-full border-[6px] border-ember-300 border-t-transparent shadow-glow-ember" />
      </div>
    </div>
  );
}
