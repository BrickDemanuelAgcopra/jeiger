import type { RpsLeaderboardEntry, RpsPlayerStats } from '@jeiger/contracts';
import { cn } from '../lib/cn.js';
import { Badge } from '../components/badge.js';

/*
 * `RPS-7`'s two read-only surfaces (P64): a player's figures and a board.
 *
 * Both take the wire shape the API answers and draw it; neither computes a
 * rank, a rate or a streak — those are `rps-standings.ts`'s in contracts and
 * arrive on the row. A component that recomputed a win rate from wins and
 * played would be a second rule that could disagree with the board it sits
 * beside.
 *
 * Copy comes in as props: this package is the design system, and the words
 * are the app's (`next-intl` on the web), so every label is passed rather than
 * held.
 */

export interface RpsStatLabels {
  readonly played: string;
  readonly wins: string;
  readonly losses: string;
  readonly forfeitsGiven: string;
  readonly forfeitsTaken: string;
  readonly fallbacks: string;
  readonly currentStreak: string;
  readonly bestStreak: string;
}

export const RPS_STAT_KEYS = [
  'played',
  'wins',
  'losses',
  'currentStreak',
  'bestStreak',
  'forfeitsGiven',
  'forfeitsTaken',
  'fallbacks',
] as const satisfies readonly (keyof RpsStatLabels)[];

export interface RpsStatsGridProps extends React.ComponentProps<'dl'> {
  stats: Pick<RpsPlayerStats, (typeof RPS_STAT_KEYS)[number]>;
  labels: RpsStatLabels;
}

/**
 * A player's figures as a definition list — eight tiles, the four that matter
 * most first. A `<dl>` rather than a grid of divs so a screen reader pairs
 * each number with its name.
 */
export function RpsStatsGrid({ stats, labels, className, ...props }: RpsStatsGridProps) {
  return (
    <dl
      data-slot="rps-stats-grid"
      className={cn('grid grid-cols-2 gap-3 sm:grid-cols-4', className)}
      {...props}
    >
      {RPS_STAT_KEYS.map((key) => (
        <div
          key={key}
          className="flex flex-col gap-1 rounded-card border border-border bg-surface px-4 py-3"
        >
          <dt className="type-caption text-foreground-subtle">{labels[key]}</dt>
          <dd className="type-mono text-2xl text-foreground">{stats[key]}</dd>
        </div>
      ))}
    </dl>
  );
}

export interface RpsLeaderboardLabels {
  readonly rank: string;
  readonly player: string;
  readonly wins: string;
  readonly played: string;
  readonly winRate: string;
  /** The chip beside the viewer's own row. */
  readonly you: string;
}

export interface RpsLeaderboardTableProps extends React.ComponentProps<'table'> {
  entries: readonly RpsLeaderboardEntry[];
  labels: RpsLeaderboardLabels;
  /** The viewer's account, so their row is marked. */
  viewerId?: string | undefined;
  /** Visually hidden; the section heading is the visible name. */
  caption: string;
}

/**
 * A board. The rank column is what a leaderboard *is*, so it is first and
 * monospace; the win rate is a percent the server rounded, shown as sent.
 */
export function RpsLeaderboardTable({
  entries,
  labels,
  viewerId,
  caption,
  className,
  ...props
}: RpsLeaderboardTableProps) {
  return (
    <table data-slot="rps-leaderboard" className={cn('w-full text-left', className)} {...props}>
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr className="type-caption text-foreground-subtle">
          <th scope="col" className="px-3 py-2">
            {labels.rank}
          </th>
          <th scope="col" className="px-3 py-2">
            {labels.player}
          </th>
          <th scope="col" className="px-3 py-2 text-right">
            {labels.wins}
          </th>
          <th scope="col" className="px-3 py-2 text-right">
            {labels.played}
          </th>
          <th scope="col" className="px-3 py-2 text-right">
            {labels.winRate}
          </th>
        </tr>
      </thead>
      <tbody>
        {entries.map((entry) => {
          const mine = viewerId !== undefined && entry.userId === viewerId;
          return (
            <tr
              key={entry.userId}
              aria-current={mine ? 'true' : undefined}
              className={cn('border-t border-border', mine && 'bg-brand-soft')}
            >
              <td className="px-3 py-2 type-mono text-foreground">{entry.rank}</td>
              <td className="px-3 py-2 type-body-sm text-foreground">
                <span className="inline-flex items-center gap-2">
                  {entry.displayName}
                  {mine ? (
                    <Badge tone="ember" size="sm" mono>
                      {labels.you}
                    </Badge>
                  ) : null}
                </span>
              </td>
              <td className="px-3 py-2 text-right type-mono text-foreground">{entry.wins}</td>
              <td className="px-3 py-2 text-right type-mono text-foreground-muted">
                {entry.played}
              </td>
              <td className="px-3 py-2 text-right type-mono text-foreground-muted">
                {`${entry.winRatePct}%`}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
