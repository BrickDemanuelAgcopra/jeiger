import type { RpsViewState } from '@jeiger/contracts';
import { cn } from '../lib/cn.js';
import { Card } from '../components/card.js';
import { Icon, type IconName } from '../components/icon.js';
import { CountdownRing } from './countdown-ring.js';

export interface RpsFallbackNoticeProps extends React.ComponentProps<'div'> {
  state: RpsViewState;
  /**
   * `rps.outage_grace_minutes` (PDD §21, default 60). Needed only to draw the
   * grace ring's arc; the instant it ends is `state.closesAt`, the server's.
   */
  graceMinutes?: number;
  /** "Now", in epoch milliseconds. This package starts no timers — see `RpsArena2D`. */
  now?: number;
  /** "Back to Play", "Open the event", "Report an outage" — navigation, so a slot. */
  actions?: React.ReactNode;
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
 * "it is settled, and not by the game" — and the difference is exactly whether a
 * clock is still running. A separate boolean would be a second way to say the
 * same thing, and the two could disagree.
 *
 * The imported design draws the grace period and stops there: it has no screen
 * for the fallback having *happened*, none for a cancelled game and none for an
 * expired challenge. Those are PRD §12 open questions 27 and 29; the copy below
 * is PDD §9.2's own wording, not new product behaviour.
 */
export function RpsFallbackNotice({
  state,
  graceMinutes = DEFAULT_GRACE_MINUTES,
  now,
  actions,
  className,
  ...props
}: RpsFallbackNoticeProps) {
  const notice = noticeFor(state, graceMinutes);
  const remaining = secondsUntil(state.closesAt, now);

  return (
    <Card
      data-slot="rps-fallback-notice"
      variant="outline"
      className={cn('items-center gap-4 p-6 text-center', className)}
      {...props}
    >
      {notice.showClock && remaining !== null ? (
        <CountdownRing
          total={graceMinutes * SECONDS_PER_MINUTE}
          remaining={remaining}
          tone="uv"
          label="grace period"
          data-testid="rps-grace-ring"
        />
      ) : (
        <span aria-hidden className="grid size-14 place-items-center rounded-pill bg-surface-muted">
          <Icon name={notice.icon} size={24} className={notice.color} />
        </span>
      )}

      <p className={cn('type-label', notice.color)}>{notice.kicker}</p>
      <h3 className="type-h3 text-balance text-foreground">{notice.title}</h3>
      <p className="type-body-sm text-pretty text-foreground-muted">{notice.body}</p>

      {actions ? <div className="flex w-full flex-col gap-2">{actions}</div> : null}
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
  color: string;
  showClock: boolean;
}

function noticeFor(state: RpsViewState, graceMinutes: number): Notice {
  if (state.phase === 'fallback' && state.closesAt !== null) {
    return {
      kicker: 'we lost the room for a moment',
      title: `Play is paused for up to ${graceMinutes} minutes.`,
      body: 'Timers are frozen and any commitment you made is safe. Play resumes on its own when the room reconnects.',
      icon: 'wifi-off',
      color: 'text-warning',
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
      color: 'text-uv',
      showClock: false,
    };
  }

  if (state.phase === 'expired') {
    return {
      kicker: 'nobody answered',
      title: 'The challenge expired.',
      body: `${state.opponent.name} did not accept or decline before the invitation ran out. Nothing was played and nothing is owed.`,
      icon: 'clock',
      color: 'text-warning',
      showClock: false,
    };
  }

  return {
    kicker: 'no result',
    title: 'The match was cancelled.',
    body: 'The game ended without a winner, so it did not decide the cost share. The event goes back to its organizer to settle another way.',
    icon: 'x',
    color: 'text-danger',
    showClock: false,
  };
}

function secondsUntil(closesAt: string | null, now?: number): number | null {
  if (closesAt === null) return null;
  const deadline = Date.parse(closesAt);
  if (Number.isNaN(deadline)) return null;
  return Math.max(0, Math.round((deadline - (now ?? Date.now())) / 1000));
}
