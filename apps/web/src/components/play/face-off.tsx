'use client';

/**
 * The two hands of the 3D arena, as cartoon characters over the scene
 * (TASK-154, PRD §12 q1251; the motion, q1345).
 *
 * The canvas is the stage — floor, grid, the pick-window ring — and these
 * stand on it, one per seat, the opponent's mirrored to face the viewer's.
 * `rps-face-off.ts` in `@jeiger/contracts` (shared with the phone) says what
 * each does; this only adds the clock. When a new cycle result arrives both
 * fists swing in toward each other for `SWING_MS`, then the two signs show for
 * `SHOW_MS` (the winner bursts and its sign rains), then the seats follow the
 * live pose again. A page opened on a result already decided does not replay
 * it. Under reduced motion there is no swing, and the stylesheet stops every
 * move.
 *
 * How it moves is `face-off-motion.ts`: springs written straight to `style`,
 * so the bodies bend and settle rather than restart a keyframe. The ring of
 * coins over the seats plays once this viewer has committed (`armed`), and
 * never shows anything but the three signs in turn.
 *
 * Decoration: `aria-hidden` and no pointer events. A screen reader has the
 * arena's description sentence and the HUD; the picks are made in
 * `RpsPickPanel` below.
 */

import { useEffect, useRef, useState } from 'react';
import {
  RPS_HANDS,
  SHOW_MS,
  seatView,
  seatsForResult,
  type RpsCycleResult,
  type RpsHandKind,
  type SeatView,
} from '@jeiger/contracts';
import { RpsBurst, RpsCharacter } from '@jeiger/ui';

import type { ScenePose } from '@/lib/game/scene-pose';
import { COIN_PX, FaceOffMotion, SWING_MS, type Side } from '@/components/play/face-off-motion';
import { SignalCoin } from '@/components/play/signal-coin';

export { SWING_MS };
/** The swing, then the signs long enough to be seen, then the result card. */
export const SWING_HOLD_MS = SWING_MS + 1_400;

export type FaceOffStage = 'live' | 'pump' | 'show';

export interface FaceOffProps {
  readonly pose: ScenePose;
  /** The server's newest decided cycle, from this viewer's side (`cycles.at(-1)`). */
  readonly result: RpsCycleResult | undefined;
  readonly reducedMotion: boolean;
  /** This viewer has committed this cycle, or the reveal is running: the ring and the keys play. */
  readonly armed?: boolean;
  /** Told each stage, so the arena can keep the pick keys on screen through the swing. */
  readonly onStage?: (stage: FaceOffStage) => void;
}

/** The ring's six coins, in the order the motion reads them: the three signs, twice. */
const RING = Array.from({ length: 6 }, (_, i) => ({
  id: `coin-${i}`,
  kind: RPS_HANDS[i % 3] ?? 'rock',
}));

export function FaceOff({ pose, result, reducedMotion, armed = false, onStage }: FaceOffProps) {
  const [stage, setStage] = useState<FaceOffStage>('live');
  // The cycle on screen when this arena opened: not replayed.
  const seen = useRef(result?.cycleNo ?? 0);
  const cycleNo = result?.cycleNo ?? 0;

  useEffect(() => {
    if (cycleNo <= seen.current) return;
    seen.current = cycleNo;
    const swing = reducedMotion ? 0 : SWING_MS;
    setStage(swing === 0 ? 'show' : 'pump');
    const toShow = setTimeout(() => setStage('show'), swing);
    const toLive = setTimeout(() => setStage('live'), swing + SHOW_MS);
    return () => {
      clearTimeout(toShow);
      clearTimeout(toLive);
    };
  }, [cycleNo, reducedMotion]);

  /* ------------------------------------------------------------ the motion */
  const root = useRef<HTMLDivElement>(null);
  const meBody = useRef<HTMLDivElement>(null);
  const opponentBody = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const rain = useRef<HTMLDivElement>(null);
  const motion = useRef<FaceOffMotion | null>(null);

  useEffect(() => {
    const el = root.current;
    if (reducedMotion || el === null) return;
    const me = meBody.current;
    const opponent = opponentBody.current;
    const ringEl = ring.current;
    const rainEl = rain.current;
    const template = (kind: RpsHandKind): HTMLElement | null =>
      el.querySelector<HTMLElement>(`[data-drop-template="${kind}"]`);
    const rock = template('rock');
    const paper = template('paper');
    const scissors = template('scissors');
    if (
      me === null ||
      opponent === null ||
      ringEl === null ||
      rainEl === null ||
      rock === null ||
      paper === null ||
      scissors === null
    ) {
      return;
    }
    const handle = new FaceOffMotion({
      keysRoot: el.closest<HTMLElement>('[data-slot="rps-arena-3d"]') ?? el,
      me,
      opponent,
      ring: ringEl,
      rain: rainEl,
      drops: { rock, paper, scissors },
    });
    motion.current = handle;
    return () => {
      motion.current = null;
      handle.dispose();
    };
  }, [reducedMotion]);

  const tell = useRef(onStage);
  useEffect(() => {
    tell.current = onStage;
  });
  const landed = useRef(0);
  useEffect(() => {
    tell.current?.(stage);
    const handle = motion.current;
    if (handle === null) return;
    if (stage === 'pump') {
      handle.swing();
    } else if (stage === 'show' && result !== undefined && landed.current !== result.cycleNo) {
      landed.current = result.cycleNo;
      const shot = seatsForResult(result);
      const winner: Side | null =
        shot.me.act === 'win' ? 'me' : shot.opponent.act === 'win' ? 'opponent' : null;
      handle.land(winner, winner === null ? null : shot[winner].kind);
    } else if (stage === 'live') {
      handle.settle();
    }
  }, [stage, result]);

  useEffect(() => {
    motion.current?.setArmed((armed && stage === 'live') || stage === 'pump');
  }, [armed, stage]);

  const shot = stage === 'show' && result !== undefined ? seatsForResult(result) : null;
  const pumping = stage === 'pump';

  return (
    <div
      ref={root}
      aria-hidden
      data-slot="rps-face-off"
      data-stage={stage}
      className="pointer-events-none absolute inset-0"
    >
      {/* The ring: six coins, positioned and shown by the motion; hidden until armed. */}
      <div
        ref={ring}
        className="absolute inset-x-0 top-0 h-[40%]"
        style={{ perspective: '700px', isolation: 'isolate' }}
      >
        {RING.map(({ id, kind }) => (
          <SignalCoin
            key={id}
            kind={kind}
            data-ring-coin=""
            className="absolute left-0 top-0"
            style={{
              width: COIN_PX,
              height: COIN_PX,
              margin: `${-COIN_PX / 2}px 0 0 ${-COIN_PX / 2}px`,
              opacity: 0,
              fontSize: '12px',
              willChange: 'transform, filter',
            }}
          />
        ))}
      </div>

      <div className="absolute inset-x-0 bottom-[14%] flex items-end justify-between px-[6%]">
        <Seat
          view={shot?.me ?? seatView(pose.me, pumping)}
          glow={pose.hands.me}
          body={meBody}
          swinging={!reducedMotion}
          testId="face-off-me"
        />
        <Seat
          view={shot?.opponent ?? seatView(pose.opponent, pumping)}
          glow={pose.hands.opponent}
          body={opponentBody}
          swinging={!reducedMotion}
          mirrored
          testId="face-off-opponent"
        />
      </div>

      {/* The rain falls here; the motion clones a template coin per drop. */}
      <div ref={rain} className="absolute inset-0 overflow-hidden" />
      {RPS_HANDS.map((kind) => (
        <SignalCoin
          key={kind}
          kind={kind}
          mood="happy"
          hidden
          data-drop-template={kind}
          className="absolute left-0 top-0"
          style={{ margin: '-10px 0 0 -10px', fontSize: '2px', boxShadow: 'none' }}
        />
      ))}
    </div>
  );
}

function Seat({
  view,
  glow,
  body,
  swinging,
  mirrored = false,
  testId,
}: {
  readonly view: SeatView;
  readonly glow: string;
  readonly body: React.RefObject<HTMLDivElement | null>;
  readonly swinging: boolean;
  readonly mirrored?: boolean;
  readonly testId: string;
}) {
  return (
    <div
      className="relative w-[34%] max-w-56"
      data-rps-act={view.act}
      data-rps-swing={swinging ? '' : undefined}
      data-testid={testId}
      style={{ color: glow }}
    >
      {/* Rooted at its base: the swing turns about the bottom edge. */}
      <div ref={body} className="origin-bottom">
        <RpsCharacter
          kind={view.kind}
          mood={view.mood}
          size={224}
          className={mirrored ? 'h-auto w-full -scale-x-100' : 'h-auto w-full'}
        />
      </div>
      {/* Played once, each time this seat starts winning a cycle. */}
      {view.act === 'win' ? <RpsBurst key={`${view.kind}-win`} /> : null}
    </div>
  );
}
