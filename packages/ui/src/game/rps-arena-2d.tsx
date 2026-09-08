'use client';

import type { RpsClientMessage, RpsHandKind, RpsViewState } from '@jeiger/contracts';
import { RPS_HANDS } from '@jeiger/contracts';
import { useEffect, useId, useRef, useState } from 'react';
import { cn } from '../lib/cn.js';
import { formatMoney } from '../lib/money.js';
import { Avatar } from '../components/avatar.js';
import { Button } from '../components/button.js';
import { Icon } from '../components/icon.js';
import { ArenaFloor } from './arena-floor.js';
import { CountdownRing } from './countdown-ring.js';
import { MechGlyph } from './mech-glyph.js';
import { RpsHand } from './rps-hand.js';
import { useRpsSender, type RpsMessageComposer } from './messages.js';

export type RpsFeedback = 'select' | 'commit' | 'reveal';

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
 * ## Keyboard
 *
 * The three tiles are one choice, so they are a `radiogroup` with roving
 * focus: Left/Up and Right/Down move between them and select as they go, Home
 * and End jump to the ends, and only the selected tile is in the tab order —
 * the ARIA radio-group pattern. Committing stays a separate button press,
 * because arrowing onto a hand must not be able to seal it.
 *
 * ## It decides nothing
 *
 * Selecting a tile is local intent. The commitment is a hash the caller
 * composes, the reveal is verified by the server against that hash, and the
 * outcome arrives on `lastCycleResult`. There is no beats-table in this file.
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
  const [pick, setPick] = useState<RpsHandKind | null>(null);
  const { send, pending } = useRpsSender(compose, onMessage);
  // Unique per arena: two arenas on one page sharing a radio `name` would be
  // one group, and picking in either would clear the other.
  const groupName = `rps-pick-${useId()}`;

  // A new cycle clears the local intent. Without this, cycle 3 would open with
  // cycle 2's tile still highlighted and a Commit button that looks pre-armed.
  const cycle = state.cycleNo;
  const lastCycle = useRef(cycle);
  useEffect(() => {
    if (lastCycle.current !== cycle) {
      lastCycle.current = cycle;
      setPick(null);
    }
  }, [cycle]);

  const remaining = secondsUntil(state.closesAt, now);
  const committed = state.myCommit !== 'none';

  const choose = (hand: RpsHandKind) => {
    setPick(hand);
    onSound?.('select');
    onHaptic?.('select');
  };

  const commit = () => {
    if (!pick) return;
    onSound?.('commit');
    onHaptic?.('commit');
    send({ kind: 'commit', pick });
  };

  const reveal = () => {
    onSound?.('reveal');
    onHaptic?.('reveal');
    send({ kind: 'reveal' });
  };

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
          <>
            <CountdownRing
              total={cycleSeconds}
              remaining={remaining ?? 0}
              label="to commit"
              announce="left to commit your pick"
              data-testid="rps-ring"
            />
            <fieldset className="m-0 flex gap-3 border-0 p-0">
              <legend className="sr-only">Pick your signal</legend>
              {RPS_HANDS.map((hand) => (
                <RpsHand
                  key={hand}
                  kind={hand}
                  size={TILE}
                  selected={pick === hand}
                  locked={committed}
                  onSelect={choose}
                  name={groupName}
                  data-testid={`rps-tile-${hand}`}
                />
              ))}
            </fieldset>
          </>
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
        {state.phase === 'commit' ? (
          <>
            <Button
              size="xl"
              fullWidth
              disabled={!pick || committed}
              loading={pending}
              iconLeft={<Icon name="lock" />}
              onClick={commit}
            >
              {committed ? 'Committed' : pick ? `Commit ${pick}` : 'Pick a signal'}
            </Button>
            <p className="type-label text-foreground-subtle">
              hashed on your device · no take-backs
            </p>
          </>
        ) : null}

        {state.phase === 'reveal' ? (
          state.myCommit === 'revealed' ? (
            <p className="type-label text-foreground-subtle">
              waiting for the room to verify both seals
            </p>
          ) : (
            <>
              <Button
                size="xl"
                fullWidth
                variant="uv"
                loading={pending}
                iconLeft={<Icon name="eye" />}
                onClick={reveal}
              >
                Reveal mine
              </Button>
              <p className="type-label text-foreground-subtle">
                both seals verified · nobody can change a pick now
              </p>
            </>
          )
        ) : null}

        {state.phase === 'waiting' ? (
          <p className="type-label text-foreground-subtle">
            {state.stake
              ? `${formatMoney(state.stake.amount, state.stake.currency)} on the line · cycle 1 opens when you are both in the room`
              : 'cycle 1 opens when you are both in the room'}
          </p>
        ) : null}

        {emotes && emotes.length > 0 ? (
          <div className="flex gap-2">
            {emotes.map((emote) => (
              <Button
                key={emote.id}
                size="sm"
                variant="ghost"
                aria-label={`Send ${emote.label}`}
                onClick={() => send({ kind: 'emote', emote: emote.id })}
              >
                {emote.label}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The tile sizes the design draws — a pick grid of three, and the reveal pair. */
const TILE = 100;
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
