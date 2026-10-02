import type { RpsViewState } from '@jeiger/contracts';
import { cn } from '../lib/cn.js';
import { Avatar } from '../components/avatar.js';
import { Badge } from '../components/badge.js';

export interface RpsHudProps extends React.ComponentProps<'div'> {
  state: RpsViewState;
  /**
   * The countdown-reminder offsets in minutes before the window closes —
   * `rps.reminders` (PDD §21, default `[10, 1]`), passed in because it is a
   * config row and a component that listed `T-10 · T-1` would be holding a
   * product rule. Omit to leave the strip off.
   */
  reminders?: readonly number[];
  /** Slot for room controls (sound, leave). Kept a slot so the HUD owns no navigation. */
  actions?: React.ReactNode;
}

/**
 * The heads-up display over the arena — scoreboard, cycle counter, both
 * players' status, and whether the opponent is still connected.
 *
 * The web half of `packages/ui-native/src/game/RpsHud.tsx`, and built the same
 * way for the same reason: `rps.render_mode` (PDD §21) picks between a React
 * Three Fiber scene and the 2D fallback, and **the HUD is the same in both**. So
 * it is absolutely positioned over a transparent parent and paints no
 * background. `pointer-events-none` on the frame with `pointer-events-auto` on
 * the controls is what lets a click reach the canvas underneath — without it the
 * HUD would swallow every click on a 3D hand.
 *
 * Everything on it comes from the view-state, including `bestOf`, which is
 * never assumed to be three. Nothing is derived from a previous render: a
 * reconnect (`allowReconnection`, PDD §9.2) rehydrates the room from the
 * database and the HUD has to agree with it immediately.
 *
 * The connection state is in words as well as in colour (WCAG 1.4.1).
 */
export function RpsHud({ state, reminders, actions, className, ...props }: RpsHudProps) {
  const cycleLine =
    state.cycleNo > 0
      ? `best of ${state.bestOf} · cycle ${state.cycleNo}`
      : `best of ${state.bestOf}`;

  return (
    <div
      data-slot="rps-hud"
      className={cn('pointer-events-none absolute inset-0', className)}
      {...props}
    >
      <CornerBrackets />

      <div className="flex flex-col gap-3 p-4">
        <div className="flex items-center gap-2">
          <Badge
            tone={state.opponentConnected ? 'uv' : 'warning'}
            mono
            dot
            size="sm"
            className="pointer-events-auto"
          >
            {state.opponentConnected ? 'connected' : 'reconnecting'}
          </Badge>
          <div className="flex-1" />
          <div className="pointer-events-auto flex items-center gap-2">{actions}</div>
        </div>

        <div className="flex items-center gap-3">
          <PlayerTag player={state.me} status={myStatus(state)} you />

          <div className="flex flex-1 flex-col items-center">
            <span className="type-label text-foreground-subtle">
              <span className="sr-only">
                {`${cycleLine}. You ${state.scores.me}, ${state.opponent.name} ${state.scores.opponent}.`}
              </span>
              <span aria-hidden>{cycleLine}</span>
            </span>
            <span aria-hidden className="type-h2 text-foreground">
              {`${state.scores.me} – ${state.scores.opponent}`}
            </span>
          </div>

          <PlayerTag player={state.opponent} status={opponentStatus(state)} align="end" />
        </div>

        {reminders && reminders.length > 0 ? (
          <p className="type-caption text-foreground-subtle">
            <span className="sr-only">{remindersLabel(reminders)}</span>
            <span aria-hidden>{reminders.map((minutes) => `T-${minutes}`).join(' · ')}</span>
          </p>
        ) : null}
      </div>
    </div>
  );
}

function PlayerTag({
  player,
  status,
  you,
  align = 'start',
}: {
  player: RpsViewState['me'];
  status: string;
  you?: boolean;
  align?: 'start' | 'end';
}) {
  return (
    <div
      className={cn(
        'flex min-w-0 items-center gap-2',
        align === 'end' ? 'flex-row-reverse text-right' : '',
      )}
    >
      <Avatar name={player.name} src={player.avatarUrl} size="sm" verified={player.verified} />
      <div className={cn('flex min-w-0 flex-col', align === 'end' ? 'items-end' : 'items-start')}>
        <span className="truncate type-body-sm font-semibold text-foreground">
          {you ? `${player.name} · you` : player.name}
          {player.badge === undefined ? null : (
            <span data-slot="rps-badge" className="ml-1">
              <span aria-hidden>{player.badge.glyph}</span>
              <span className="sr-only">{`, badge: ${player.badge.label}`}</span>
            </span>
          )}
        </span>
        <span className="type-label text-foreground-subtle">{status}</span>
      </div>
    </div>
  );
}

/** Four ember L-brackets — the design's frame around the arena. */
function CornerBrackets() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0">
      <span className="absolute left-3 top-3 size-5 border-l border-t border-brand" />
      <span className="absolute right-3 top-3 size-5 border-r border-t border-brand" />
      <span className="absolute bottom-3 left-3 size-5 border-b border-l border-brand" />
      <span className="absolute bottom-3 right-3 size-5 border-b border-r border-brand" />
    </div>
  );
}

/**
 * What this viewer has done in the current cycle.
 *
 * `revealed` is a distinct state from `committed` because the reveal is what
 * the server verifies against the hash (PDD §9.2) — a screen that showed the
 * same thing for both would hide the moment the pick became provable.
 */
function myStatus(state: RpsViewState): string {
  if (state.myCommit === 'revealed') return 'revealed';
  if (state.myCommit === 'committed') return 'committed';
  return state.phase === 'commit' ? 'picking…' : 'ready';
}

function opponentStatus(state: RpsViewState): string {
  if (!state.opponentConnected) return state.phase === 'waiting' ? 'connecting…' : 'reconnecting…';
  if (state.opponentCommitted) return 'committed';
  return state.phase === 'commit' ? 'picking…' : 'ready';
}

function remindersLabel(reminders: readonly number[]): string {
  const list = reminders.map((minutes) => `${minutes} minute${minutes === 1 ? '' : 's'}`);
  return `Reminders before the window closes: ${list.join(', ')}.`;
}
