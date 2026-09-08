import type { RpsCycleResult, RpsViewState } from '@jeiger/contracts';
import { Pressable, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { Avatar } from '../core/Avatar';
import { Badge, type BadgeTone } from '../core/Badge';
import { formatMoney } from '../lib/money';
import { MechGlyph } from './MechGlyph';

export interface RpsHistoryRowProps {
  /** A finished game. `phase` is one of the terminal four. */
  state: RpsViewState;
  /** Subtitle under the opponent's name — the design puts the date there. */
  when?: string;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * One past match in the history list (`RPS-7`).
 *
 * The same `RpsViewState` a live room renders, in a terminal phase — a finished
 * game *is* its own history entry, and giving history a second shape would mean
 * two things to keep in step with the room.
 *
 * The money column is signed from this viewer's side: a win is money somebody
 * else paid, a loss is money paid. The sign is read from `finalResult.outcome`,
 * never derived from the score, because a match can end on a forfeit or fall
 * back to an even split without the score explaining which.
 *
 * Sign and colour are never the only signal — the outcome word is in the badge
 * and in the row's accessible name (WCAG 1.4.1).
 */
export function RpsHistoryRow({ state, when, onPress, style, testID }: RpsHistoryRowProps) {
  const theme = useTheme();

  const outcome = outcomeOf(state);
  const money = moneyLine(state, outcome);

  // A `Pressable` rather than a `View` with `onTouchEnd`: a raw touch handler
  // fires on any lift inside the row, does not respond to a screen reader's
  // activation, and gives no pressed state. `Pressable` is the only thing that
  // makes `accessibilityRole="button"` true.
  const Row = onPress ? Pressable : View;

  return (
    <Row
      testID={testID}
      accessible
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={accessibleLabel(state, outcome, money, when)}
      onPress={onPress}
      style={[
        {
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.space[3],
          paddingVertical: theme.space[3],
          paddingHorizontal: theme.space[4],
          borderTopWidth: 1,
          borderColor: theme.colors.border,
        },
        style,
      ]}
    >
      <Avatar
        name={state.opponent.name}
        src={state.opponent.avatarUrl}
        size="sm"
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
          {when ? `${state.eventTitle} · ${when}` : state.eventTitle}
        </Text>
        {state.cycles && state.cycles.length > 0 ? (
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{ flexDirection: 'row', gap: theme.space[2], marginTop: theme.space[1] }}
          >
            {state.cycles.map((cycle) => (
              <CyclePair key={cycle.cycleNo} result={cycle} />
            ))}
          </View>
        ) : null}
      </View>

      <View style={{ alignItems: 'flex-end', gap: theme.space[1] }}>
        <Text style={{ ...theme.type.mono, color: theme.colors.foreground }}>
          {`${state.scores.me} – ${state.scores.opponent}`}
        </Text>
        {money ? (
          <Text
            style={{
              ...theme.type.caption,
              color: outcome === 'win' ? theme.colors.success : theme.colors.foregroundMuted,
            }}
          >
            {money}
          </Text>
        ) : null}
        <Badge tone={OUTCOME_TONE[outcome]} mono size="sm">
          {outcome}
        </Badge>
      </View>
    </Row>
  );
}

/** The two hands of one cycle, side by side, the winner's joints lit. */
function CyclePair({ result }: { result: RpsCycleResult }) {
  const theme = useTheme();
  const winner =
    result.outcome === 'win'
      ? result.myPick
      : result.outcome === 'loss'
        ? result.opponentPick
        : null;

  if (!result.myPick && !result.opponentPick) {
    return (
      <Text style={{ ...theme.type.label, color: theme.colors.foregroundSubtle }}>no pick</Text>
    );
  }

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[1] }}>
      {result.myPick ? (
        <MechGlyph kind={result.myPick} size={PAIR} lit={winner === result.myPick} />
      ) : null}
      {result.opponentPick ? (
        <MechGlyph kind={result.opponentPick} size={PAIR} lit={winner === result.opponentPick} />
      ) : null}
    </View>
  );
}

const PAIR = 16;

type HistoryOutcome = 'win' | 'loss' | 'forfeit' | 'cancelled' | 'fifty-fifty';

const OUTCOME_TONE: Readonly<Record<HistoryOutcome, BadgeTone>> = {
  win: 'success',
  loss: 'danger',
  forfeit: 'warning',
  cancelled: 'neutral',
  'fifty-fifty': 'uv',
};

/**
 * How the match ended, from this viewer's side.
 *
 * `forfeit` is a *decided* match whose last cycle nobody played — the design
 * lists it as its own outcome because "0 – 2" with no hands is a different
 * story from "0 – 2" with six.
 */
function outcomeOf(state: RpsViewState): HistoryOutcome {
  if (state.phase === 'fallback') return 'fifty-fifty';
  if (state.phase === 'cancelled' || state.phase === 'expired') return 'cancelled';

  const decidedByForfeit = state.cycles?.at(-1)?.reason === 'forfeit';
  if (decidedByForfeit) return 'forfeit';

  return state.finalResult?.outcome === 'win' ? 'win' : 'loss';
}

/**
 * What the match cost or saved, signed.
 *
 * `null` when there is no stake or nothing was settled — an unsigned figure on
 * a cancelled match would read as a charge that never happened.
 */
function moneyLine(state: RpsViewState, outcome: HistoryOutcome): string | null {
  if (!state.stake || outcome === 'cancelled') return null;
  const amount = formatMoney(state.stake.amount, state.stake.currency);
  if (outcome === 'fifty-fifty') return `split · ${amount}`;
  return outcome === 'win' ? `+${amount}` : `−${amount}`;
}

function accessibleLabel(
  state: RpsViewState,
  outcome: HistoryOutcome,
  money: string | null,
  when?: string,
): string {
  const parts = [
    `${state.opponent.name}, ${state.eventTitle}`,
    when,
    `${state.scores.me} to ${state.scores.opponent}`,
    outcome,
    money ?? undefined,
  ].filter(Boolean);
  return `${parts.join('. ')}.`;
}
