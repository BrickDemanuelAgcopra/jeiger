import type { RpsClientMessage, RpsHandKind, RpsViewState } from '@jeiger/contracts';
import { RPS_HANDS } from '@jeiger/contracts';
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { Avatar } from '../core/Avatar';
import { Button } from '../core/Button';
import { Icon } from '../core/Icon';
import { formatMoney } from '../lib/money';
import { ArenaFloor } from './ArenaFloor';
import { CountdownRing } from './CountdownRing';
import { MechGlyph } from './MechGlyph';
import { RpsHand } from './RpsHand';
import { useRpsSender, type RpsMessageComposer } from './messages';

export type RpsFeedback = 'select' | 'commit' | 'reveal';

export interface RpsArena2DProps {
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
   * interval would keep ticking in a backgrounded app and in every unmounted
   * test, and the deadline it is counting to is the server's anyway
   * (`closesAt`). The app ticks and passes the value down, which also makes
   * every countdown state directly renderable in a story.
   */
  now?: number;
  /** Cosmetic emotes to offer, if any. The catalogue itself is P102's (PDD §9.4). */
  emotes?: readonly { id: string; label: string }[];
  /** Haptic and sound hooks. Props, so this package causes no side effects. */
  onHaptic?: (feedback: RpsFeedback) => void;
  onSound?: (feedback: RpsFeedback) => void;
  /** Disarm the orbit and the tile spring (WCAG 2.3.3). See `useReducedMotion`. */
  reducedMotion?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * The 2D arena — what `rps.render_mode = "2d"` renders (PDD §9.3).
 *
 * Three phases live here: `waiting` (the room is open, the opponent is not in
 * it yet), `commit` (the pick window) and `reveal` (both commitments are in).
 * A resolved cycle and a decided match are `RpsResultSheet`; an outage or a
 * cancellation is `RpsFallbackNotice`.
 *
 * ## It decides nothing
 *
 * Selecting a tile is a local intent and nothing more. The commitment is a hash
 * the caller composes, the reveal is verified by the server against that hash,
 * and the outcome arrives on `lastCycleResult`. There is no beats-table in this
 * file — a client that could name a winner is a client whose answer could
 * disagree with the room's, which is the whole reason `RPS-6` makes picks
 * server-authoritative.
 *
 * The countdown is display only. A ring that has run out means nothing until
 * the server says so: the deadline lives in Postgres `rps_cycles` with a Redis
 * TTL, and a BullMQ delayed job resolves the forfeit whether or not anyone is
 * connected (PDD §9.2).
 */
export function RpsArena2D({
  state,
  compose,
  onMessage,
  cycleSeconds,
  now,
  emotes,
  onHaptic,
  onSound,
  reducedMotion = false,
  style,
  testID,
}: RpsArena2DProps) {
  const theme = useTheme();
  const [pick, setPick] = useState<RpsHandKind | null>(null);
  const { send, pending } = useRpsSender(compose, onMessage);

  // Scoped to the caller's `testID`, because a story shows several arenas at
  // once and duplicate ids make every query in it ambiguous.
  const id = (suffix: string) => `${testID ?? 'rps'}-${suffix}`;

  // A new cycle clears the local intent. Without this, cycle 3 would open with
  // cycle 2's tile still highlighted and a Lock button that looks pre-armed.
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
    onHaptic?.('select');
    onSound?.('select');
  };

  const commit = () => {
    if (!pick) return;
    onHaptic?.('commit');
    onSound?.('commit');
    send({ kind: 'commit', pick });
  };

  const reveal = () => {
    onHaptic?.('reveal');
    onSound?.('reveal');
    send({ kind: 'reveal' });
  };

  return (
    <View
      testID={testID}
      style={[{ flex: 1, backgroundColor: theme.colors.canvas, overflow: 'hidden' }, style]}
    >
      <ArenaFloor tone={state.phase === 'waiting' ? 'uv' : 'ember'} />

      <View
        style={{
          flex: 1,
          justifyContent: 'center',
          alignItems: 'center',
          gap: theme.space[5],
          padding: theme.space[4],
        }}
      >
        {state.phase === 'waiting' ? (
          <WaitingOrbit state={state} reducedMotion={reducedMotion} />
        ) : null}

        {state.phase === 'commit' ? (
          <>
            <CountdownRing
              total={cycleSeconds}
              remaining={remaining ?? 0}
              label="to commit"
              announce="left to commit your pick"
              testID={id('ring')}
            />
            <View style={{ flexDirection: 'row', gap: theme.space[3] }}>
              {RPS_HANDS.map((hand) => (
                <RpsHand
                  key={hand}
                  kind={hand}
                  size={TILE}
                  selected={pick === hand}
                  locked={committed}
                  onSelect={choose}
                  testID={id(`tile-${hand}`)}
                />
              ))}
            </View>
          </>
        ) : null}

        {state.phase === 'reveal' ? (
          <View style={{ alignItems: 'center', gap: theme.space[3] }}>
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
              testID={id('reveal-opponent')}
            />
            <Text style={{ ...theme.type.h3, color: theme.colors.foregroundSubtle }}>vs</Text>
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
              testID={id('reveal-mine')}
            />
          </View>
        ) : null}
      </View>

      <View style={{ padding: theme.space[4], gap: theme.space[2] }}>
        {state.phase === 'commit' ? (
          <>
            <Button
              size="xl"
              fullWidth
              disabled={!pick || committed}
              loading={pending}
              iconLeft={<Icon name="lock" size={18} />}
              onPress={commit}
            >
              {committed ? 'Committed' : pick ? `Commit ${pick}` : 'Pick a signal'}
            </Button>
            <Caption>hashed on your device · no take-backs</Caption>
          </>
        ) : null}

        {state.phase === 'reveal' ? (
          state.myCommit === 'revealed' ? (
            <Caption>waiting for the room to verify both seals</Caption>
          ) : (
            <>
              <Button
                size="xl"
                fullWidth
                variant="uv"
                loading={pending}
                iconLeft={<Icon name="eye" size={18} />}
                onPress={reveal}
              >
                Reveal mine
              </Button>
              <Caption>both seals verified · nobody can change a pick now</Caption>
            </>
          )
        ) : null}

        {state.phase === 'waiting' ? (
          <Caption>
            {state.stake
              ? `${formatMoney(state.stake.amount, state.stake.currency)} on the line · cycle 1 opens when you are both in the room`
              : 'cycle 1 opens when you are both in the room'}
          </Caption>
        ) : null}

        {emotes && emotes.length > 0 ? (
          <View style={{ flexDirection: 'row', gap: theme.space[2], justifyContent: 'center' }}>
            {emotes.map((emote) => (
              <Button
                key={emote.id}
                size="sm"
                variant="ghost"
                onPress={() => send({ kind: 'emote', emote: emote.id })}
                accessibilityLabel={`Send ${emote.label}`}
              >
                {emote.label}
              </Button>
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** The tile sizes the design draws — a pick grid of three, and the reveal pair. */
const TILE = 100;
const REVEAL_TILE = 140;
/** One full turn of the waiting-room orbit. */
const ORBIT_MS = 14_000;
const ORBIT_RADIUS = 110;
const ORBIT_GLYPH = 34;

function Caption({ children }: { children: React.ReactNode }) {
  const theme = useTheme();
  return (
    <Text
      style={{ ...theme.type.label, color: theme.colors.foregroundSubtle, textAlign: 'center' }}
    >
      {children}
    </Text>
  );
}

/**
 * The waiting room: three signals orbiting the opponent's avatar.
 *
 * Under reduced motion the glyphs are placed at their three rest angles and the
 * animation never starts — not merely paused, because a paused `Animated.loop`
 * still holds a driver (WCAG 2.3.3).
 */
function WaitingOrbit({ state, reducedMotion }: { state: RpsViewState; reducedMotion: boolean }) {
  const theme = useTheme();
  // `useState`, not `useRef().current`: reading a ref during render is what
  // the lint rule forbids, and the value is created once either way.
  const [spin] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (reducedMotion) return;
    const loop = Animated.loop(
      Animated.timing(spin, {
        toValue: 1,
        duration: ORBIT_MS,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [reducedMotion, spin]);

  const diameter = ORBIT_RADIUS * 2 + ORBIT_GLYPH;

  return (
    <View style={{ alignItems: 'center', gap: theme.space[4] }}>
      <View
        style={{
          width: diameter,
          height: diameter,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {RPS_HANDS.map((hand, index) => {
          const base = (index / RPS_HANDS.length) * 360;
          const rotate = reducedMotion
            ? `${base}deg`
            : spin.interpolate({
                inputRange: [0, 1],
                outputRange: [`${base}deg`, `${base + 360}deg`],
              });
          return (
            <Animated.View
              key={hand}
              pointerEvents="none"
              style={{
                position: 'absolute',
                width: diameter,
                height: diameter,
                alignItems: 'center',
                transform: [{ rotate }],
              }}
            >
              <MechGlyph kind={hand} size={ORBIT_GLYPH} lit={false} />
            </Animated.View>
          );
        })}
        <Avatar
          name={state.opponent.name}
          src={state.opponent.avatarUrl}
          size="xl"
          verified={state.opponent.verified}
        />
      </View>

      <Text
        accessibilityRole="header"
        style={{ ...theme.type.h2, color: theme.colors.foreground, textAlign: 'center' }}
      >
        {`${state.opponent.name} accepted the challenge.`}
      </Text>
      <Text
        style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted, textAlign: 'center' }}
      >
        {state.opponentConnected
          ? 'Both of you are in the room.'
          : `Waiting for ${state.opponent.name} to connect. We will message you if it takes a while.`}
      </Text>
    </View>
  );
}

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
