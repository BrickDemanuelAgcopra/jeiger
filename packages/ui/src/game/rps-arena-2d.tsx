'use client';

import type { RpsClientMessage, RpsViewState } from '@jeiger/contracts';
import { RPS_HANDS } from '@jeiger/contracts';
import { cn } from '../lib/cn.js';
import { formatMoney } from '../lib/money.js';
import { Avatar } from '../components/avatar.js';
import { ArenaFloor } from './arena-floor.js';
import { CountdownRing } from './countdown-ring.js';
import { MechGlyph } from './mech-glyph.js';
import { RpsHand } from './rps-hand.js';
import { RpsPickPanel, type RpsFeedback } from './rps-pick-panel.js';
import type { RpsMessageComposer } from './messages.js';

export type { RpsFeedback } from './rps-pick-panel.js';

export interface RpsArena2DProps extends Omit<React.ComponentProps<'div'>, 'onSelect'> {
  state: RpsViewState;
  /** Turns an intent into a room message. See `messages.ts` — this package holds no crypto. */
  compose: RpsMessageComposer;
  onMessage: (message: RpsClientMessage) => void;
  /**
   * The pick window in seconds — `rps.cycle_minutes × 60` (PDD §21). Passed in
   * because it is a config row; the ring needs it to draw an arc, and nothing
   * here assumes thirty minutes.
   */
  cycleSeconds: number;
  /**
   * "Now", in epoch milliseconds.
   *
   * **This package starts no timers.** A design-system component that owned an
   * interval would keep ticking in a background tab and in every unmounted
   * test, and the deadline it counts to is the server's anyway (`closesAt`).
   * The app ticks and passes the value down, which also makes every countdown
   * state directly renderable in a story.
   */
  now?: number;
  /** Cosmetic emotes to offer, if any. The catalogue itself is P102's (PDD §9.4). */
  emotes?: readonly { id: string; label: string }[];
  /** Sound and haptic hooks. Props, so this package causes no side effects. */
  onSound?: (feedback: RpsFeedback) => void;
  onHaptic?: (feedback: RpsFeedback) => void;
}

/**
 * The 2D arena — what `rps.render_mode = "2d"` renders (PDD §9.3).
 *
 * The web half of `packages/ui-native/src/game/RpsArena2D.tsx`. Three phases
 * live here: `waiting`, `commit` and `reveal`. A resolved cycle and a decided
 * match are `RpsResultSheet`; an outage or a cancellation is
 * `RpsFallbackNotice`.
 *
 * ## The controls are `RpsPickPanel`
 *
 * The tiles, Commit, Reveal and the emote row live in `rps-pick-panel.tsx`
 * (P62), shared with the 3D arena so a pick is made the same way — keyboard,
 * screen reader and test id alike — whatever is drawn behind it. This file
 * draws the 2D scene around them: the waiting orbit, the ring, the sealed
 * pair.
 *
 * ## It decides nothing
 *
 * The commitment is a hash the caller composes, the reveal is verified by the
 * server against that hash, and the outcome arrives on `lastCycleResult`.
 * There is no beats-table in this file.
 *
 * The countdown is display only: the deadline lives in Postgres `rps_cycles`
 * with a Redis TTL, and a BullMQ delayed job resolves the forfeit whether or
 * not anyone is connected (PDD §9.2).
 */
export function RpsArena2D({
  state,
  compose,
  onMessage,
  cycleSeconds,
  now,
  emotes,
  onSound,
  onHaptic,
  className,
  ...props
}: RpsArena2DProps) {
  const remaining = secondsUntil(state.closesAt, now);

  return (
    <div
      data-slot="rps-arena-2d"
      className={cn('relative flex min-h-0 flex-col overflow-hidden bg-canvas', className)}
      {...props}
    >
      <ArenaFloor tone={state.phase === 'waiting' ? 'uv' : 'ember'} />

      <div className="relative flex flex-1 flex-col items-center justify-center gap-5 p-4">
        {state.phase === 'waiting' ? <WaitingOrbit state={state} /> : null}

        {state.phase === 'commit' ? (
          <CountdownRing
            total={cycleSeconds}
            remaining={remaining ?? 0}
            label="to commit"
            announce="left to commit your pick"
            data-testid="rps-ring"
          />
        ) : null}

        {state.phase === 'reveal' ? (
          <div className="flex flex-col items-center gap-3">
            <RpsHand
              kind={state.lastCycleResult?.opponentPick ?? 'rock'}
              size={REVEAL_TILE}
              hidden={state.lastCycleResult?.opponentPick == null}
              selected={state.lastCycleResult?.opponentPick != null}
              label={
                state.lastCycleResult?.opponentPick
                  ? `${state.opponent.name} · ${state.lastCycleResult.opponentPick}`
                  : `${state.opponent.name}'s seal`
              }
              data-testid="rps-reveal-opponent"
            />
            <span className="type-h3 text-foreground-subtle">vs</span>
            <RpsHand
              kind={state.lastCycleResult?.myPick ?? 'rock'}
              size={REVEAL_TILE}
              hidden={state.myCommit !== 'revealed'}
              selected={state.myCommit === 'revealed'}
              label={
                state.myCommit === 'revealed' && state.lastCycleResult?.myPick
                  ? `you · ${state.lastCycleResult.myPick}`
                  : 'your seal'
              }
              data-testid="rps-reveal-mine"
            />
          </div>
        ) : null}
      </div>

      <div className="relative flex flex-col items-center gap-2 p-4">
        <RpsPickPanel
          state={state}
          compose={compose}
          onMessage={onMessage}
          emotes={emotes}
          onSound={onSound}
          onHaptic={onHaptic}
          className="w-full"
        />

        {state.phase === 'waiting' ? (
          <p className="type-label text-foreground-subtle">
            {state.stake
              ? `${formatMoney(state.stake.amount, state.stake.currency)} on the line · cycle 1 opens when you are both in the room`
              : 'cycle 1 opens when you are both in the room'}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** The reveal pair's tile size. The pick grid's is `RpsPickPanel`'s. */
const REVEAL_TILE = 140;
const ORBIT_RADIUS = 110;
const ORBIT_GLYPH = 34;

/**
 * The waiting room: three signals orbiting the opponent's avatar.
 *
 * The orbit is a CSS animation, so `prefers-reduced-motion` disarms it through
 * the token layer — `packages/config/tailwind/preset.css` zeroes every duration
 * inside that media query, and `motion-reduce:animate-none` stops the loop
 * outright (WCAG 2.3.3). Nothing here needs a `reducedMotion` prop; the native
 * side needs one only because React Native has no media queries.
 */
function WaitingOrbit({ state }: { state: RpsViewState }) {
  const diameter = ORBIT_RADIUS * 2 + ORBIT_GLYPH;

  return (
    <div className="flex flex-col items-center gap-4">
      <div
        className="relative grid place-items-center"
        style={{ width: diameter, height: diameter }}
      >
        {RPS_HANDS.map((hand, index) => (
          <span
            key={hand}
            aria-hidden
            className="absolute inset-0 grid animate-spin place-items-start justify-center motion-reduce:animate-none"
            style={{
              animationDuration: `${ORBIT_SECONDS + index * 3}s`,
              animationDelay: `${-index * 5}s`,
            }}
          >
            <MechGlyph kind={hand} size={ORBIT_GLYPH} lit={false} />
          </span>
        ))}
        <Avatar
          name={state.opponent.name}
          src={state.opponent.avatarUrl}
          size="xl"
          verified={state.opponent.verified}
        />
      </div>

      <h2 className="type-h2 text-balance text-center text-foreground">
        {`${state.opponent.name} accepted the challenge.`}
      </h2>
      <p className="type-body-sm text-center text-foreground-muted">
        {state.opponentConnected
          ? 'Both of you are in the room.'
          : `Waiting for ${state.opponent.name} to connect. We will message you if it takes a while.`}
      </p>
    </div>
  );
}

const ORBIT_SECONDS = 14;

/**
 * Seconds between now and the server's deadline.
 *
 * `null` when there is no clock running, which `CountdownRing` renders as a
 * spent window rather than as a negative arc.
 */
function secondsUntil(closesAt: string | null, now?: number): number | null {
  if (closesAt === null) return null;
  const deadline = Date.parse(closesAt);
  if (Number.isNaN(deadline)) return null;
  return Math.max(0, Math.round((deadline - (now ?? Date.now())) / 1000));
}
