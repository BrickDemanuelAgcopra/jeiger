import type { RpsPhase, RpsViewState } from '@jeiger/contracts';
import { cn } from '../lib/cn.js';
import { formatMoney } from '../lib/money.js';
import { Avatar } from '../components/avatar.js';
import { Badge } from '../components/badge.js';
import { Card } from '../components/card.js';

export interface RpsChallengeCardProps extends React.ComponentProps<'div'> {
  state: RpsViewState;
  /**
   * "Now", in epoch milliseconds — see `RpsArena2D`. Only used to say how much
   * of the window is left; this package starts no timers.
   */
  now?: number;
  /** The row's call to action. A slot, so the card owns no navigation. */
  action?: React.ReactNode;
}

/**
 * One challenge, as the Play dashboard lists it (`RPS-1`, `RPS-2`).
 *
 * The web half of `packages/ui-native/src/game/RpsChallengeCard.tsx`. A
 * challenge is issued from the Date Event form and accepted or rejected from an
 * emailed or texted form — that decision surface is `InvitationDecisionBar`, not
 * this. This is the entry in the challenger's own list.
 *
 * Every line is read from `RpsViewState`, and the status sentence is chosen by
 * `phase`, so a card cannot claim a game is live when the room has closed. The
 * row carries one accessible name so a reader hears a sentence rather than
 * walking four separate text nodes.
 */
export function RpsChallengeCard({
  state,
  now,
  action,
  className,
  ...props
}: RpsChallengeCardProps) {
  const status = statusLine(state, now);
  const label = `${state.opponent.name}. ${state.eventTitle}. ${status}.`;

  return (
    <Card data-slot="rps-challenge-card" className={cn('gap-3 p-3', className)} {...props}>
      <article className="flex items-center gap-3" aria-label={label}>
        <Avatar
          name={state.opponent.name}
          src={state.opponent.avatarUrl}
          size="md"
          verified={state.opponent.verified}
        />

        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate type-body-sm font-semibold text-foreground">
            {state.opponent.name}
          </span>
          <span className="truncate type-caption text-foreground-subtle">{state.eventTitle}</span>
          <span className="truncate type-caption text-foreground-muted">{status}</span>
        </div>

        <div className="flex flex-col items-end gap-2">
          {state.stake ? (
            <span className="type-price text-foreground">
              {formatMoney(state.stake.amount, state.stake.currency)}
            </span>
          ) : null}
          <Badge tone={STATUS_TONE[state.phase]} mono size="sm">
            {PHASE_BADGE[state.phase]}
          </Badge>
        </div>
      </article>

      {action ? <div>{action}</div> : null}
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
const PHASE_BADGE: Readonly<Record<RpsPhase, string>> = {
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

type Tone = 'neutral' | 'ember' | 'uv' | 'success' | 'warning' | 'danger';

const STATUS_TONE: Readonly<Record<RpsPhase, Tone>> = {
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
 * arena, where there is one of it. Hours all the way up, as the design writes
 * it — "64h left" rather than "2d left", because an invitation expiry is
 * something people count in hours.
 */
function windowLeft(closesAt: string | null, now?: number): string | null {
  if (closesAt === null) return null;
  const deadline = Date.parse(closesAt);
  if (Number.isNaN(deadline)) return null;

  const minutes = Math.floor((deadline - (now ?? Date.now())) / MINUTE_MS);
  if (minutes <= 0) return 'closed';
  if (minutes < HOUR_MINUTES) return `${minutes}m left`;
  return `${Math.floor(minutes / HOUR_MINUTES)}h left`;
}
