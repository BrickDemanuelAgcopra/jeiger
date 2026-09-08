import type { RpsCycleResult, RpsViewState } from '@jeiger/contracts';
import { cn } from '../lib/cn.js';
import { formatMoney } from '../lib/money.js';
import { Avatar } from '../components/avatar.js';
import { Badge } from '../components/badge.js';
import { MechGlyph } from './mech-glyph.js';

export interface RpsHistoryRowProps extends React.ComponentProps<'article'> {
  /** A finished game. `phase` is one of the terminal four. */
  state: RpsViewState;
  /** Subtitle beside the event — the design puts the date there. */
  when?: string;
}

/**
 * One past match in the history list (`RPS-7`).
 *
 * The web half of `packages/ui-native/src/game/RpsHistoryRow.tsx`. It takes the
 * same `RpsViewState` a live room renders, in a terminal phase — a finished game
 * *is* its own history entry, and giving history a second shape would mean two
 * things to keep in step with the room.
 *
 * The money column is signed from this viewer's side: a win is money somebody
 * else paid, a loss is money paid. The sign is read from `finalResult.outcome`,
 * never derived from the score, because a match can end on a forfeit or fall
 * back to an even split without the score explaining which.
 *
 * Sign and colour are never the only signal — the outcome word is in the badge
 * and in the row's accessible name (WCAG 1.4.1).
 */
export function RpsHistoryRow({ state, when, className, ...props }: RpsHistoryRowProps) {
  const outcome = outcomeOf(state);
  const money = moneyLine(state, outcome);

  return (
    <article
      data-slot="rps-history-row"
      aria-label={accessibleLabel(state, outcome, money, when)}
      className={cn('flex items-center gap-3 border-t border-border px-4 py-3', className)}
      {...props}
    >
      <Avatar
        name={state.opponent.name}
        src={state.opponent.avatarUrl}
        size="sm"
        verified={state.opponent.verified}
      />

      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate type-body-sm font-semibold text-foreground">
          {state.opponent.name}
        </span>
        <span className="truncate type-caption text-foreground-subtle">
          {when ? `${state.eventTitle} · ${when}` : state.eventTitle}
        </span>
        {state.cycles && state.cycles.length > 0 ? (
          <div aria-hidden className="mt-0.5 flex gap-2">
            {state.cycles.map((cycle) => (
              <CyclePair key={cycle.cycleNo} result={cycle} />
            ))}
          </div>
        ) : null}
      </div>

      <div className="flex flex-col items-end gap-0.5">
        <span className="type-mono text-foreground">
          {`${state.scores.me} – ${state.scores.opponent}`}
        </span>
        {money ? (
          <span
            className={cn(
              'type-caption',
              outcome === 'win' ? 'text-success' : 'text-foreground-muted',
            )}
          >
            {money}
          </span>
        ) : null}
        <Badge tone={OUTCOME_TONE[outcome]} mono size="sm">
          {outcome}
        </Badge>
      </div>
    </article>
  );
}

/** The two hands of one cycle, side by side, the winner's joints lit. */
function CyclePair({ result }: { result: RpsCycleResult }) {
  const winner =
    result.outcome === 'win'
      ? result.myPick
      : result.outcome === 'loss'
        ? result.opponentPick
        : null;

  if (!result.myPick && !result.opponentPick) {
    return <span className="type-label text-foreground-subtle">no pick</span>;
  }

  return (
    <span className="inline-flex items-center gap-1">
      {result.myPick ? (
        <MechGlyph kind={result.myPick} size={PAIR} lit={winner === result.myPick} />
      ) : null}
      {result.opponentPick ? (
        <MechGlyph kind={result.opponentPick} size={PAIR} lit={winner === result.opponentPick} />
      ) : null}
    </span>
  );
}

const PAIR = 16;

type HistoryOutcome = 'win' | 'loss' | 'forfeit' | 'cancelled' | 'fifty-fifty';

const OUTCOME_TONE: Readonly<
  Record<HistoryOutcome, 'success' | 'danger' | 'warning' | 'neutral' | 'uv'>
> = {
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
