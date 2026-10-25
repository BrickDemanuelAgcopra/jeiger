'use client';

/**
 * The two hands of the 3D arena, as cartoon characters over the scene
 * (TASK-154, PRD §12 q1251).
 *
 * The canvas is the stage — floor, grid, the pick-window ring — and these
 * stand on it, one per seat, the opponent's mirrored to face the viewer's.
 * `rps-face-off.ts` in `@jeiger/contracts` (shared with the phone) says what
 * each does; this only adds the clock. When
 * a new cycle result arrives both fists pump for `PUMP_MS`, then the two signs
 * show for `SHOW_MS` (the winner bursts), then the seats follow the live pose
 * again. A page opened on a result already decided does not replay it. Under
 * reduced motion there is no pump, and the stylesheet stops every move.
 *
 * Decoration: `aria-hidden` and no pointer events. A screen reader has the
 * arena's description sentence and the HUD; the picks are made in
 * `RpsPickPanel` below.
 */

import { useEffect, useRef, useState } from 'react';
import {
  PUMP_MS,
  SHOW_MS,
  seatView,
  seatsForResult,
  type RpsCycleResult,
  type SeatView,
} from '@jeiger/contracts';
import { RpsBurst, RpsCharacter } from '@jeiger/ui';

import type { ScenePose } from '@/lib/game/scene-pose';

export interface FaceOffProps {
  readonly pose: ScenePose;
  /** The server's newest decided cycle, from this viewer's side (`cycles.at(-1)`). */
  readonly result: RpsCycleResult | undefined;
  readonly reducedMotion: boolean;
}

type Stage = 'live' | 'pump' | 'show';

export function FaceOff({ pose, result, reducedMotion }: FaceOffProps) {
  const [stage, setStage] = useState<Stage>('live');
  // The cycle on screen when this arena opened: not replayed.
  const seen = useRef(result?.cycleNo ?? 0);
  const cycleNo = result?.cycleNo ?? 0;

  useEffect(() => {
    if (cycleNo <= seen.current) return;
    seen.current = cycleNo;
    const pump = reducedMotion ? 0 : PUMP_MS;
    setStage(pump === 0 ? 'show' : 'pump');
    const toShow = setTimeout(() => setStage('show'), pump);
    const toLive = setTimeout(() => setStage('live'), pump + SHOW_MS);
    return () => {
      clearTimeout(toShow);
      clearTimeout(toLive);
    };
  }, [cycleNo, reducedMotion]);

  const shot = stage === 'show' && result !== undefined ? seatsForResult(result) : null;
  const pumping = stage === 'pump';

  return (
    <div
      aria-hidden
      data-slot="rps-face-off"
      data-stage={stage}
      className="pointer-events-none absolute inset-x-0 bottom-[14%] flex items-end justify-between px-[6%]"
    >
      <Seat
        view={shot?.me ?? seatView(pose.me, pumping)}
        glow={pose.hands.me}
        testId="face-off-me"
      />
      <Seat
        view={shot?.opponent ?? seatView(pose.opponent, pumping)}
        glow={pose.hands.opponent}
        mirrored
        testId="face-off-opponent"
      />
    </div>
  );
}
function Seat({
  view,
  glow,
  mirrored = false,
  testId,
}: {
  readonly view: SeatView;
  readonly glow: string;
  readonly mirrored?: boolean;
  readonly testId: string;
}) {
  return (
    <div
      className="relative w-[34%] max-w-56"
      data-rps-act={view.act}
      data-testid={testId}
      style={{ color: glow }}
    >
      <RpsCharacter
        kind={view.kind}
        mood={view.mood}
        size={224}
        className={mirrored ? 'h-auto w-full -scale-x-100' : 'h-auto w-full'}
      />
      {/* Played once, each time this seat starts winning a cycle. */}
      {view.act === 'win' ? <RpsBurst key={`${view.kind}-win`} /> : null}
    </div>
  );
}
