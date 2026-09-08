import type { RpsViewState } from '@jeiger/contracts';
import type { ReactNode } from 'react';
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { Avatar } from '../core/Avatar';
import { Badge, type BadgeTone } from '../core/Badge';
import { Card } from '../commerce/Card';
import { formatMoney } from '../lib/money';

export interface RpsChallengeCardProps {
  state: RpsViewState;
  /**
   * "Now", in epoch milliseconds — see `RpsArena2D`. Only used to say how much
   * of the window is left; this package starts no timers.
   */
  now?: number;
  /** The row's call to action. A slot, so the card owns no navigation. */
  action?: ReactNode;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * One challenge, as the Play dashboard lists it (`RPS-1`, `RPS-2`).
 *
 * A challenge is issued from the Date Event form and the invitee accepts or
 * rejects it from an emailed or texted form — that decision surface is the
 * invitation form (`InvitationDecisionBar`), not this. This is the entry in the
 * challenger's own list: who, which event, where the match has got to, what is
 * on the line, and one action.
 *
 * Every line of it is read from `RpsViewState`. The status sentence is chosen by
 * `phase`, so a card cannot claim a game is live when the room has closed.
 */
export function RpsChallengeCard({
  state,
  now,
  action,
  onPress,
  style,
  testID,
}: RpsChallengeCardProps) {
  const theme = useTheme();

  const status = statusLine(state, now);
  const tone = STATUS_TONE[state.phase];
  const label = `${state.opponent.name}. ${state.eventTitle}. ${status}.`;

  // `Card` forwards an accessible name only on its pressable branch, so a
  // non-pressable row has to carry its own — otherwise a reader walks four
  // separate text nodes and has to assemble the sentence itself.
  const rowLabel = onPress ? {} : { accessible: true, accessibilityLabel: label };

  return (
    <Card
      onPress={onPress}
      padding={theme.space[3]}
      style={style}
      testID={testID}
      accessibilityLabel={label}
    >
      <View
        {...rowLabel}
        style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[3] }}
      >
        <Avatar
          name={state.opponent.name}
          src={state.opponent.avatarUrl}
          size="md"
          verified={state.opponent.verified}
        />

        <View style={{ flex: 1, minWidth: 0, gap: theme.space[1] }}>
          <Text
            numberOfLines={1}
            style={{
              ...theme.type.bodySm,
              fontFamily: theme.fonts.body.semibold,
              color: theme.colors.foreground,
            }}
          >
            {state.opponent.name}
          </Text>
          <Text
            numberOfLines={1}
            style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}
          >
            {state.eventTitle}
          </Text>
          <Text
            numberOfLines={1}
            style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}
          >
            {status}
          </Text>
        </View>

        <View style={{ alignItems: 'flex-end', gap: theme.space[2] }}>
          {state.stake ? (
            <Text style={{ ...theme.type.price, color: theme.colors.foreground }}>
              {formatMoney(state.stake.amount, state.stake.currency)}
            </Text>
          ) : null}
          <Badge tone={tone} mono size="sm">
            {PHASE_BADGE[state.phase]}
          </Badge>
        </View>
      </View>

      {action ? <View style={{ marginTop: theme.space[3] }}>{action}</View> : null}
    </Card>
  );
}

/**
 * The one-line status, per phase.
 *
 * Terminal phases say what happened rather than what is left, because a
 * countdown on a closed room is noise — and, in the case of `expired`, a clock
 * that has already run out is precisely the thing being reported.
 */
function statusLine(state: RpsViewState, now?: number): string {
  const score = `${state.scores.me} – ${state.scores.opponent}`;
  const left = windowLeft(state.closesAt, now);

  switch (state.phase) {
    case 'challenge':
      return left ? `Challenge sent · ${left}` : 'Challenge sent';
    case 'waiting':
      return state.opponentConnected
        ? 'Accepted · cycle 1 opening'
        : 'Accepted · waiting for cycle 1';
    case 'commit':
      return left
        ? `${score} · cycle ${state.cycleNo} open · ${left}`
        : `${score} · cycle ${state.cycleNo} open`;
    case 'reveal':
      return `${score} · cycle ${state.cycleNo} revealing`;
    case 'cycle_result':
      return `${score} · cycle ${state.cycleNo} resolved`;
    case 'match_result':
      return `${score} · final`;
    case 'fallback':
      return state.closesAt
        ? `Paused · ${left ?? 'outage'}`
        : 'Settled fifty-fifty · server outage';
    case 'cancelled':
      return 'Cancelled';
    case 'expired':
      return 'Challenge expired';
  }
}

/** The badge word, per phase. */
const PHASE_BADGE: Readonly<Record<RpsViewState['phase'], string>> = {
  challenge: 'sent',
  waiting: 'accepted',
  commit: 'your turn',
  reveal: 'revealing',
  cycle_result: 'cycle done',
  match_result: 'final',
  fallback: 'outage',
  cancelled: 'cancelled',
  expired: 'expired',
};

const STATUS_TONE: Readonly<Record<RpsViewState['phase'], BadgeTone>> = {
  challenge: 'neutral',
  waiting: 'uv',
  commit: 'ember',
  reveal: 'uv',
  cycle_result: 'neutral',
  match_result: 'success',
  fallback: 'warning',
  cancelled: 'danger',
  expired: 'warning',
};

const MINUTE_MS = 60_000;
const HOUR_MINUTES = 60;

/**
 * How much of the server's window is left, coarsely.
 *
 * Coarse on purpose: this is a list row, and a ticking second counter in a list
 * would be a timer per row. The precise clock is `CountdownRing` inside the
 * arena, where there is one of it.
 */
function windowLeft(closesAt: string | null, now?: number): string | null {
  if (closesAt === null) return null;
  const deadline = Date.parse(closesAt);
  if (Number.isNaN(deadline)) return null;

  const minutes = Math.floor((deadline - (now ?? Date.now())) / MINUTE_MS);
  if (minutes <= 0) return 'closed';
  if (minutes < HOUR_MINUTES) return `${minutes}m left`;
  // Hours all the way up, as the design writes it — "64h left" rather than
  // "2d left", because an invitation expiry is something people count in hours.
  return `${Math.floor(minutes / HOUR_MINUTES)}h left`;
}
