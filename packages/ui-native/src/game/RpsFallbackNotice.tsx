import type { RpsViewState } from '@jeiger/contracts';
import type { ReactNode } from 'react';
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { Icon, type IconName } from '../core/Icon';
import { Card } from '../commerce/Card';
import { CountdownRing } from './CountdownRing';

export interface RpsFallbackNoticeProps {
  state: RpsViewState;
  /**
   * `rps.outage_grace_minutes` (PDD §21, default 60). Needed only to draw the
   * grace ring's arc; the instant it ends is `state.closesAt`, the server's.
   */
  graceMinutes?: number;
  /** "Now", in epoch milliseconds. This package starts no timers — see `RpsArena2D`. */
  now?: number;
  /** "Back to Play", "Open the event", "Report an outage" — navigation, so a slot. */
  actions?: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * The four ways a game ends without a played result.
 *
 * | `phase` | `closesAt` | What it says |
 * |---|---|---|
 * | `fallback` | set | the outage grace period is running; the room will resume |
 * | `fallback` | `null` | the grace expired and the cost share fell back to `FIFTY_FIFTY` |
 * | `cancelled` | — | the game ended with nothing decided |
 * | `expired` | — | the challenge was never answered |
 *
 * ## Why `closesAt` is what separates the two fallback states
 *
 * PDD §9.2 gives the game server `rps.outage_grace_minutes` to come back before
 * the event falls back to `FIFTY_FIFTY`, "so event confirmation never blocks on
 * the game". Those are two different messages — one is "hold on", the other is
 * "it is settled, and not by the game" — and the difference is exactly whether
 * a clock is still running. A separate boolean would be a second way to say the
 * same thing, and the two could disagree.
 *
 * ## What the imported design does not contain
 *
 * The mock draws the grace period and stops there; it has no screen for the
 * fallback having *happened*, none for a cancelled game, and none for an
 * expired challenge. Those three are PRD §12 open questions (27, 29); the copy
 * below is PDD §9.2's own wording and the working default recorded there, not
 * an invention of new product behaviour.
 */
export function RpsFallbackNotice({
  state,
  graceMinutes = DEFAULT_GRACE_MINUTES,
  now,
  actions,
  style,
  testID,
}: RpsFallbackNoticeProps) {
  const theme = useTheme();
  const notice = noticeFor(state, graceMinutes);
  const remaining = secondsUntil(state.closesAt, now);

  return (
    <Card
      variant="outline"
      padding={theme.space[5]}
      style={style}
      testID={testID}
      accessibilityLabel={`${notice.title} ${notice.body}`}
    >
      <View style={{ alignItems: 'center', gap: theme.space[4] }}>
        {notice.showClock && remaining !== null ? (
          <CountdownRing
            total={graceMinutes * SECONDS_PER_MINUTE}
            remaining={remaining}
            tone="uv"
            label="grace period"
            testID="rps-grace-ring"
          />
        ) : (
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{
              width: theme.control.xl,
              height: theme.control.xl,
              borderRadius: theme.radius.pill,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: theme.colors.surfaceMuted,
            }}
          >
            <Icon name={notice.icon} size={theme.space[6]} color={theme.colors[notice.color]} />
          </View>
        )}

        <Text
          accessibilityRole="header"
          style={{ ...theme.type.label, color: theme.colors[notice.color], textAlign: 'center' }}
        >
          {notice.kicker}
        </Text>
        <Text style={{ ...theme.type.h3, color: theme.colors.foreground, textAlign: 'center' }}>
          {notice.title}
        </Text>
        <Text
          style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted, textAlign: 'center' }}
        >
          {notice.body}
        </Text>

        {actions ? (
          <View style={{ alignSelf: 'stretch', gap: theme.space[2] }}>{actions}</View>
        ) : null}
      </View>
    </Card>
  );
}

/** PDD §21's default for `rps.outage_grace_minutes`, used only to draw an arc. */
const DEFAULT_GRACE_MINUTES = 60;
const SECONDS_PER_MINUTE = 60;

interface Notice {
  kicker: string;
  title: string;
  body: string;
  icon: IconName;
  color: 'warning' | 'danger' | 'uv';
  showClock: boolean;
}

function noticeFor(state: RpsViewState, graceMinutes: number): Notice {
  if (state.phase === 'fallback' && state.closesAt !== null) {
    return {
      kicker: 'we lost the room for a moment',
      title: `Play is paused for up to ${graceMinutes} minutes.`,
      body: 'Timers are frozen and any commitment you made is safe. Play resumes on its own when the room reconnects.',
      icon: 'wifi-off',
      color: 'warning',
      showClock: true,
    };
  }

  if (state.phase === 'fallback') {
    return {
      kicker: 'settled without the game',
      // TASK-211: the 50/50 is proposed; both people confirm it.
      title: 'We suggest a fifty-fifty split.',
      body: 'The game server did not come back inside the grace period, so we suggest an even split rather than waiting on a match. Nothing is charged until you both confirm.',
      icon: 'wifi-off',
      color: 'uv',
      showClock: false,
    };
  }

  if (state.phase === 'expired') {
    return {
      kicker: 'nobody answered',
      title: 'The challenge expired.',
      body: `${state.opponent.name} did not accept or decline before the invitation ran out. Nothing was played and nothing is owed.`,
      icon: 'clock',
      color: 'warning',
      showClock: false,
    };
  }

  return {
    kicker: 'no result',
    title: 'The match was cancelled.',
    body: 'The game ended without a winner, so it did not decide the cost share. The event goes back to its organizer to settle another way.',
    icon: 'x',
    color: 'danger',
    showClock: false,
  };
}

function secondsUntil(closesAt: string | null, now?: number): number | null {
  if (closesAt === null) return null;
  const deadline = Date.parse(closesAt);
  if (Number.isNaN(deadline)) return null;
  return Math.max(0, Math.round((deadline - (now ?? Date.now())) / 1000));
}
