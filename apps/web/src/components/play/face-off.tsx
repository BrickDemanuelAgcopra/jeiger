'use client';

/**
 * The two hands of the 3D arena and the hall they stand in (TASK-154, PRD §12
 * q1251; the springs, q1345; the round and the hall, TASK-298, q1502).
 *
 * Two canvases hold the hall (`hall.ts`), one behind the characters and one in
 * front, and the characters stand between them, one per seat, the opponent's
 * mirrored to face the viewer's. `rps-face-off.ts` in `@jeiger/contracts`
 * (shared with the phone) says what each seat may show; this only adds the
 * clock. When a new cycle result arrives both fists pump (`pump`), the two
 * signs are thrown and shove each other about (`clash`), then the result
 * stands (`show`) before the seats follow the live pose again. A page opened
 * on a result already decided does not replay it. Under reduced motion there
 * is no round: the hall is one still picture and the signs simply appear.
 *
 * How it moves is `face-off-motion.ts`, written straight to the DOM.
 *
 * Decoration: `aria-hidden`. A screen reader has the arena's description
 * sentence and the HUD; the picks are made in `RpsPickPanel` below. A pointer
 * may poke or drag a character, which changes nothing.
 */

import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  RPS_HANDS,
  SHOW_MS,
  seatView,
  seatsForResult,
  type RpsCycleResult,
  type RpsHandKind,
  type SeatView,
} from '@jeiger/contracts';
import { cn, RpsCharacter } from '@jeiger/ui';

import type { ScenePose } from '@/lib/game/scene-pose';
import {
  AT_EASE,
  BURST_AT_MS,
  COIN_PX,
  DRAWN_AT_MS,
  FaceOffMotion,
  placeSeat,
  PUMP_UP_MS,
  ROUND_HOLD_MS,
  ROUND_MS,
  SEAT_PX,
  SHOW_DRAW_MS,
  SHOW_WINNER_MS,
  type FaceOffWords,
} from '@/components/play/face-off-motion';
import { Hall, type Side } from '@/components/play/hall';
import { hallColours, resolveLook } from '@/components/play/hall-look';
import { SignalCoin } from '@/components/play/signal-coin';

export { ROUND_HOLD_MS, ROUND_MS };

export type FaceOffStage = 'live' | 'pump' | 'clash' | 'show';

export interface FaceOffProps {
  readonly pose: ScenePose;
  /** The server's newest decided cycle, from this viewer's side (`cycles.at(-1)`). */
  readonly result: RpsCycleResult | undefined;
  readonly reducedMotion: boolean;
  /** What this viewer has chosen and not yet committed. Never the opponent's. */
  readonly picked?: RpsHandKind | null;
  /** This viewer has committed this cycle, or the reveal is running: the ring and the keys play. */
  readonly armed?: boolean;
  /** Told each stage, so the arena can keep the pick keys on screen through the round. */
  readonly onStage?: (stage: FaceOffStage) => void;
  /** This browser gives no canvas: the page draws the 2D arena instead. */
  readonly onUnavailable?: () => void;
}

/** The ring's six coins, in the order the motion reads them: the three signs, twice. */
const RING = Array.from({ length: 6 }, (_, i) => ({
  id: `coin-${i}`,
  kind: RPS_HANDS[i % 3] ?? 'rock',
}));

export function FaceOff({
  pose,
  result,
  reducedMotion,
  picked = null,
  armed = false,
  onStage,
  onUnavailable,
}: FaceOffProps) {
  const t = useTranslations('games.call');
  const [stage, setStage] = useState<FaceOffStage>('live');
  // The cycle on screen when this arena opened: not replayed.
  const seen = useRef(result?.cycleNo ?? 0);
  const cycleNo = result?.cycleNo ?? 0;
  const drawn = result?.outcome === 'draw';

  useEffect(() => {
    if (cycleNo <= seen.current) return;
    seen.current = cycleNo;
    setStage(reducedMotion ? 'show' : 'pump');
    const shown = drawn ? DRAWN_AT_MS : BURST_AT_MS;
    const timers = reducedMotion
      ? [setTimeout(() => setStage('live'), SHOW_MS)]
      : [
          setTimeout(() => setStage('clash'), PUMP_UP_MS),
          setTimeout(() => setStage('show'), shown),
          setTimeout(() => setStage('live'), shown + (drawn ? SHOW_DRAW_MS : SHOW_WINNER_MS)),
        ];
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [cycleNo, drawn, reducedMotion]);

  const shot = useMemo(() => (result === undefined ? null : seatsForResult(result)), [result]);
  const live = useMemo(
    () => ({ me: seatView(pose.me, false), opponent: seatView(pose.opponent, false) }),
    [pose.me, pose.opponent],
  );
  const words: FaceOffWords = useMemo(
    () => ({
      rock: t('rock'),
      paper: t('paper'),
      scissors: t('scissors'),
      shoot: t('shoot'),
      fight: t('fight'),
      win: t('win'),
      loss: t('loss'),
      draw: t('draw'),
    }),
    [t],
  );

  /* ------------------------------------------------------------ the motion */
  const root = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLCanvasElement>(null);
  const front = useRef<HTMLCanvasElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const seatMe = useRef<HTMLDivElement>(null);
  const seatOpponent = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const call = useRef<HTMLSpanElement>(null);
  const motion = useRef<FaceOffMotion | null>(null);
  const still = useRef<(() => void) | null>(null);

  const unavailable = useRef(onUnavailable);
  const tell = useRef(onStage);
  // What is on now, for a motion made after it began.
  const now = useRef({ pose, live, picked, armed: armed && stage === 'live' });
  useEffect(() => {
    unavailable.current = onUnavailable;
    tell.current = onStage;
    now.current = { pose, live, picked, armed: armed && stage === 'live' };
  });

  useEffect(() => {
    const parts = {
      stage: root.current,
      back: back.current,
      front: front.current,
      probe: probe.current,
      me: seatMe.current,
      opponent: seatOpponent.current,
      ring: ring.current,
      call: call.current,
    };
    const { stage: el, me, opponent } = parts;
    const [glove, rival] = [me?.querySelector('svg'), opponent?.querySelector('svg')];
    if (
      el === null ||
      parts.back === null ||
      parts.front === null ||
      parts.probe === null ||
      me === null ||
      opponent === null ||
      parts.ring === null ||
      parts.call === null ||
      !glove ||
      !rival
    ) {
      return;
    }
    const colours = resolveLook(hallColours(now.current.pose), parts.probe);
    const hall = Hall.on(parts.back, parts.front, colours, reducedMotion);
    if (hall === null) {
      unavailable.current?.();
      return;
    }
    const seats: Record<Side, HTMLElement> = { me, opponent };
    let refit: () => void;
    let handle: FaceOffMotion | null = null;
    if (reducedMotion) {
      // One picture, repainted when the room or its size changes.
      still.current = () => {
        hall.frame(3, 0);
        for (const side of ['me', 'opponent'] as const) {
          const at = hall.seat(side);
          placeSeat(seats[side], at.x, at.y, at.scale * AT_EASE);
        }
      };
      refit = () => {
        hall.resize(el.clientWidth, el.clientHeight);
        still.current?.();
      };
    } else {
      handle = new FaceOffMotion({
        keysRoot: el.closest<HTMLElement>('[data-slot="rps-arena-3d"]') ?? el,
        stage: el,
        seats,
        characters: { me: glove, opponent: rival },
        ring: parts.ring,
        call: parts.call,
        hall,
        words,
      });
      handle.follow(now.current.live, now.current.picked);
      handle.setArmed(now.current.armed);
      motion.current = handle;
      refit = () => handle?.resize();
    }
    refit();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(refit);
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      motion.current = null;
      still.current = null;
      handle?.dispose();
    };
  }, [reducedMotion, words]);

  // Only the room's colours and the pick window: a new second must not restart a seat.
  const colours = useMemo(() => hallColours(pose), [pose]);
  const paintKey = JSON.stringify(colours);
  useEffect(() => {
    if (probe.current === null) return;
    motion.current?.setLook(resolveLook(JSON.parse(paintKey), probe.current));
    still.current?.();
  }, [paintKey]);

  useEffect(() => {
    motion.current?.follow(live, picked);
  }, [live, picked]);

  const played = useRef(0);
  const was = useRef<FaceOffStage>('live');
  useEffect(() => {
    const changed = was.current !== stage;
    was.current = stage;
    tell.current?.(stage);
    if (stage === 'pump' && shot !== null && played.current !== cycleNo) {
      played.current = cycleNo;
      motion.current?.play(shot);
    } else if (stage === 'live' && changed) {
      motion.current?.settle();
    }
  }, [stage, shot, cycleNo]);

  useEffect(() => {
    if (stage === 'live') motion.current?.setArmed(armed);
  }, [armed, stage]);

  /** What each seat is, in words the page and its tests can read. */
  const views =
    stage === 'pump'
      ? { me: seatView(pose.me, true), opponent: seatView(pose.opponent, true) }
      : stage !== 'live' && shot !== null
        ? shot
        : reducedMotion && picked !== null
          ? { ...live, me: { ...live.me, kind: picked, mood: 'happy' as const } }
          : live;
  // Moving, the words are the motion's to write; still, the result is said once.
  const said =
    reducedMotion && stage === 'show' && result !== undefined ? words[result.outcome] : null;

  return (
    <div
      ref={root}
      aria-hidden
      data-slot="rps-face-off"
      data-stage={stage}
      className="@container pointer-events-none absolute inset-0 overflow-hidden will-change-transform"
    >
      <canvas ref={back} className="absolute inset-0 size-full" />
      <span ref={probe} className="hidden" />

      <Seat
        ref={seatMe}
        view={views.me}
        deciding={stage === 'clash'}
        moving={!reducedMotion}
        testId="face-off-me"
      />
      <Seat
        ref={seatOpponent}
        view={views.opponent}
        deciding={stage === 'clash'}
        moving={!reducedMotion}
        mirrored
        testId="face-off-opponent"
      />

      {/* Over both seats, whichever of them is in front. */}
      <canvas ref={front} className="absolute inset-0 z-10 size-full" />

      {/* The ring: six coins, positioned and shown by the motion; hidden until armed. */}
      <div
        ref={ring}
        className="absolute inset-x-0 top-0 z-10 h-[40%]"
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

      {/* "Rock", "Paper", "Scissors", "Shoot!" and who took it, one at a time. */}
      <div className="absolute inset-x-0 top-[6%] z-20 text-center">
        <span
          key={reducedMotion ? 'still' : 'moving'}
          ref={call}
          data-testid="face-off-call"
          className="inline-block font-display text-[clamp(2rem,7cqw,3.25rem)] font-bold leading-none tracking-tight text-bone"
          style={{
            textShadow: '0 2px 24px var(--color-regolith-0), 0 1px 3px var(--color-regolith-0)',
          }}
        >
          {said}
        </span>
      </div>
    </div>
  );
}

function Seat({
  ref,
  view,
  deciding,
  moving,
  mirrored = false,
  testId,
}: {
  readonly ref: React.RefObject<HTMLDivElement | null>;
  readonly view: SeatView;
  /** The signs are out and nobody has won yet: say so rather than name a winner early. */
  readonly deciding: boolean;
  readonly moving: boolean;
  readonly mirrored?: boolean;
  readonly testId: string;
}) {
  return (
    <div
      ref={ref}
      className="pointer-events-auto absolute left-0 top-0 touch-pan-y cursor-grab will-change-transform active:cursor-grabbing"
      data-rps-act={deciding ? 'clash' : view.act}
      data-rps-kind={view.kind}
      data-testid={testId}
      style={{
        width: SEAT_PX.width,
        visibility: 'hidden',
      }}
    >
      {/* Moving, the rig owns the drawing and React never touches it again;
          still, the drawing is the view. The key keeps the two apart. */}
      <RpsCharacter
        key={moving ? 'moving' : 'still'}
        kind={moving ? 'rock' : view.kind}
        mood={moving ? 'idle' : view.mood}
        className={cn('block aspect-[240/290] h-auto w-full', mirrored && '-scale-x-100')}
      />
    </div>
  );
}
