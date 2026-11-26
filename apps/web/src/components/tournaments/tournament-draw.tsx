/**
 * A division's draw (TASK-244e · `TRN-9`; feature map §14a "Bracket & pool
 * views"): a single-elimination stage as a bracket of rounds (Final, Semifinals,
 * Quarterfinals, then numbered rounds; the bronze match apart), a round robin
 * or pools stage as pools of rounds of pairs. A side with no entry yet names
 * where it comes from (a seed, the winner of a match, a pool place) — a bye is
 * never a match (ADR-182), so it is never drawn.
 *
 * No directive: it holds no state, so the public page renders it on the server
 * and the unit test renders it under a provider.
 */

import { useTranslations } from 'next-intl';
import { Badge, cn } from '@jeiger/ui';
import type {
  TournamentMatchView,
  TournamentPublicEntryView,
  TournamentStageView,
} from '@jeiger/contracts';

import {
  bracketLayout,
  poolGroups,
  poolLetter,
  slotLabel,
  type EntryName,
  type SlotLabel,
} from '@/lib/tournament-view';

export interface TournamentDrawProps {
  readonly divisionName: string;
  readonly stages: readonly TournamentStageView[];
  readonly entries: readonly TournamentPublicEntryView[];
}

export function TournamentDraw({
  divisionName,
  stages,
  entries,
}: TournamentDrawProps): React.JSX.Element {
  const t = useTranslations('tournaments.draw');
  const names = new Map<string, EntryName>(
    entries.map((entry) => [entry.id, { displayName: entry.displayName, seed: entry.seed }]),
  );

  if (stages.length === 0) {
    return <p className="text-sm text-foreground-muted">{t('none')}</p>;
  }

  return (
    <div className="flex flex-col gap-6">
      {stages
        .toSorted((a, b) => a.ordinal - b.ordinal)
        .map((stage) =>
          stage.kind === 'single_elimination' ? (
            <Bracket key={stage.id} stage={stage} names={names} divisionName={divisionName} />
          ) : (
            <Pools key={stage.id} stage={stage} names={names} divisionName={divisionName} />
          ),
        )}
    </div>
  );
}

function Bracket({
  stage,
  names,
  divisionName,
}: {
  readonly stage: TournamentStageView;
  readonly names: ReadonlyMap<string, EntryName>;
  readonly divisionName: string;
}): React.JSX.Element {
  const t = useTranslations('tournaments.draw');
  const layout = bracketLayout(stage);
  const roundName = (fromEnd: number, round: number): string =>
    fromEnd === 0
      ? t('final')
      : fromEnd === 1
        ? t('semifinals')
        : fromEnd === 2
          ? t('quarterfinals')
          : t('round', { round });

  return (
    <section
      aria-label={t('bracketLabel', { division: divisionName })}
      data-testid="tournament-bracket"
      className="flex flex-col gap-3"
    >
      <h3 className="type-label">{t('bracket')}</h3>
      <ol className="flex gap-4 overflow-x-auto pb-2">
        {layout.rounds.map((round) => (
          <li
            key={round.round}
            className="flex min-w-56 flex-col gap-2"
            data-testid="bracket-round"
            data-round={round.round}
          >
            <h4 className="text-xs font-semibold uppercase tracking-wide text-foreground-muted">
              {roundName(round.fromEnd, round.round)}
            </h4>
            <ol className="flex flex-1 flex-col justify-around gap-3">
              {round.matches.map((match) => (
                <li key={match.id}>
                  <MatchCard match={match} names={names} />
                </li>
              ))}
            </ol>
          </li>
        ))}
      </ol>
      {layout.thirdPlace === null ? null : (
        <div className="flex max-w-56 flex-col gap-2" data-testid="bracket-third-place">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-foreground-muted">
            {t('thirdPlace')}
          </h4>
          <MatchCard match={layout.thirdPlace} names={names} />
        </div>
      )}
    </section>
  );
}

function Pools({
  stage,
  names,
  divisionName,
}: {
  readonly stage: TournamentStageView;
  readonly names: ReadonlyMap<string, EntryName>;
  readonly divisionName: string;
}): React.JSX.Element {
  const t = useTranslations('tournaments.draw');
  return (
    <section
      aria-label={t('poolsLabel', { division: divisionName })}
      data-testid="tournament-pools"
      className="flex flex-col gap-3"
    >
      <h3 className="type-label">{stage.kind === 'round_robin' ? t('roundRobin') : t('pools')}</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        {poolGroups(stage).map((group) => (
          <div
            key={group.pool ?? 'all'}
            className="flex flex-col gap-2"
            data-testid="tournament-pool"
          >
            {group.pool === null ? null : (
              <h4 className="text-sm font-semibold">
                {t('pool', { pool: poolLetter(group.pool) })}
              </h4>
            )}
            <ol className="flex flex-col gap-3">
              {group.rounds.map((round) => (
                <li key={round.round} className="flex flex-col gap-1">
                  <span className="text-xs font-semibold uppercase tracking-wide text-foreground-muted">
                    {t('round', { round: round.round })}
                  </span>
                  <ul className="flex flex-col gap-2">
                    {round.matches.map((match) => (
                      <li key={match.id}>
                        <MatchCard match={match} names={names} />
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
    </section>
  );
}

function MatchCard({
  match,
  names,
}: {
  readonly match: TournamentMatchView;
  readonly names: ReadonlyMap<string, EntryName>;
}): React.JSX.Element {
  const t = useTranslations('tournaments.draw');
  const a = slotLabel(match.entryA, match.sourceA, names);
  const b = slotLabel(match.entryB, match.sourceB, names);
  return (
    <div
      className="flex flex-col gap-1 rounded-md border border-border bg-surface px-3 py-2 text-sm"
      data-testid="tournament-match"
      data-status={match.status}
    >
      <Side label={a} won={match.winnerEntry !== null && match.winnerEntry === match.entryA} />
      <span className="sr-only">{t('versus')}</span>
      <Side label={b} won={match.winnerEntry !== null && match.winnerEntry === match.entryB} />
      {match.status === 'final' || match.status === 'unassigned' ? null : (
        <Badge size="sm">{t(`status.${match.status}`)}</Badge>
      )}
    </div>
  );
}

function Side({
  label,
  won,
}: {
  readonly label: SlotLabel;
  readonly won: boolean;
}): React.JSX.Element {
  const t = useTranslations('tournaments.draw');
  const text = (() => {
    switch (label.kind) {
      case 'entry':
        return label.name;
      case 'seed':
        return t('seed', { seed: label.seed });
      case 'winner':
        return t('winnerOf', { round: label.round, match: label.match });
      case 'loser':
        return t('loserOf', { round: label.round, match: label.match });
      case 'pool_place':
        return t('poolPlace', { pool: label.pool, place: label.place });
      case 'unknown':
        return t('unknown');
    }
  })();
  return (
    <span
      className={cn(
        'flex items-center justify-between gap-2',
        label.kind === 'entry' ? 'text-foreground' : 'italic text-foreground-muted',
        won && 'font-semibold',
      )}
      data-slot-kind={label.kind}
    >
      <span>{text}</span>
      {label.kind === 'entry' && label.seed !== null ? (
        <span className="text-xs text-foreground-muted">
          {t('seedShort', { seed: label.seed })}
        </span>
      ) : null}
      {won ? <span className="sr-only">{t('won')}</span> : null}
    </span>
  );
}
