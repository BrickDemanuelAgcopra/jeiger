/**
 * A division's draw (TASK-244e · `TRN-9`; feature map §14a "Bracket & pool
 * views"): a single-elimination stage as a bracket of rounds (Final, Semifinals,
 * Quarterfinals, then numbered rounds; the bronze match apart), a round robin
 * or pools stage as pools of rounds of pairs. A side with no entry yet names
 * where it comes from (a seed, the winner of a match, a pool place) — a bye is
 * never a match (ADR-182), so it is never drawn.
 *
 * TASK-244e: the public draw view carries each match's status and winner only
 * (`TournamentMatchView`, unchanged so strict clients keep parsing). Where the
 * viewer can read a match's detail (`GET …/matches`: staff every match, a
 * player their own), the card adds its court, its time in the tournament's
 * zone and its score.
 *
 * TASK-245a (q1375): a double-elimination stage is drawn as its three brackets
 * — winners, losers, grand final — and a side coming from another bracket says
 * which ("Loser of winners' round 2, match 1"); a grand-final reset that was
 * not needed shows as void.
 *
 * TASK-248 (q1396): a Swiss stage is drawn like a round robin — its rounds of
 * pairs as the organizer paired them, one round at a time.
 *
 * No directive: it holds no state, so the public page renders it on the server
 * and the unit test renders it under a provider.
 */

import { useLocale, useTranslations } from 'next-intl';
import { Badge, cn } from '@jeiger/ui';
import type {
  TournamentMatchDetailView,
  TournamentMatchView,
  TournamentPublicEntryView,
  TournamentStageView,
} from '@jeiger/contracts';

import {
  bracketLayout,
  eliminationLayout,
  poolGroups,
  poolLetter,
  slotLabel,
  type EntryName,
  type SlotLabel,
} from '@/lib/tournament-view';
import { scoreText } from '@/lib/tournament-scoring';

/** What a card adds when the viewer can read the match's detail. */
interface MatchExtras {
  readonly details: Readonly<Record<string, TournamentMatchDetailView>>;
  readonly timezone: string;
}

const NO_DETAILS: Readonly<Record<string, TournamentMatchDetailView>> = {};

export interface TournamentDrawProps {
  readonly divisionName: string;
  readonly stages: readonly TournamentStageView[];
  readonly entries: readonly TournamentPublicEntryView[];
  /** TASK-244e: the matches the viewer can read in detail, by id (none for a visitor). */
  readonly matchDetails?: Readonly<Record<string, TournamentMatchDetailView>>;
  /** The tournament's zone, for a detailed match's time. */
  readonly timezone?: string;
}

export function TournamentDraw({
  divisionName,
  stages,
  entries,
  matchDetails = NO_DETAILS,
  timezone = 'UTC',
}: TournamentDrawProps): React.JSX.Element {
  const extras: MatchExtras = { details: matchDetails, timezone };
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
            <Bracket
              key={stage.id}
              stage={stage}
              names={names}
              divisionName={divisionName}
              extras={extras}
            />
          ) : stage.kind === 'double_elimination' ? (
            <DoubleElimination
              key={stage.id}
              stage={stage}
              names={names}
              divisionName={divisionName}
              extras={extras}
            />
          ) : (
            <Pools
              key={stage.id}
              stage={stage}
              names={names}
              divisionName={divisionName}
              extras={extras}
            />
          ),
        )}
    </div>
  );
}

function Bracket({
  stage,
  names,
  divisionName,
  extras,
}: {
  readonly stage: TournamentStageView;
  readonly names: ReadonlyMap<string, EntryName>;
  readonly divisionName: string;
  readonly extras: MatchExtras;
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
                  <MatchCard match={match} names={names} extras={extras} />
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
          <MatchCard match={layout.thirdPlace} names={names} extras={extras} />
        </div>
      )}
    </section>
  );
}

function DoubleElimination({
  stage,
  names,
  divisionName,
  extras,
}: {
  readonly stage: TournamentStageView;
  readonly names: ReadonlyMap<string, EntryName>;
  readonly divisionName: string;
  readonly extras: MatchExtras;
}): React.JSX.Element {
  const t = useTranslations('tournaments.draw');
  const roundName = (
    bracket: 'winners' | 'losers' | 'grand_final',
    fromEnd: number,
    round: number,
  ): string => {
    if (bracket === 'grand_final') return round === 1 ? t('grandFinal') : t('grandFinalReset');
    if (fromEnd === 0) return bracket === 'winners' ? t('winnersFinal') : t('losersFinal');
    return t('round', { round });
  };
  return (
    <section
      aria-label={t('bracketLabel', { division: divisionName })}
      data-testid="tournament-double-elimination"
      className="flex flex-col gap-4"
    >
      {eliminationLayout(stage).map((section) => (
        <div
          key={section.bracket}
          className="flex flex-col gap-3"
          data-testid="elimination-bracket"
          data-bracket={section.bracket}
        >
          <h3 className="type-label">{t(`brackets.${section.bracket}`)}</h3>
          <ol className="flex gap-4 overflow-x-auto pb-2">
            {section.rounds.map((round) => (
              <li
                key={round.round}
                className="flex min-w-56 flex-col gap-2"
                data-testid="bracket-round"
                data-round={round.round}
              >
                <h4 className="text-xs font-semibold uppercase tracking-wide text-foreground-muted">
                  {roundName(section.bracket, round.fromEnd, round.round)}
                </h4>
                <ol className="flex flex-1 flex-col justify-around gap-3">
                  {round.matches.map((match) => (
                    <li key={match.id}>
                      <MatchCard match={match} names={names} extras={extras} />
                    </li>
                  ))}
                </ol>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </section>
  );
}

function Pools({
  stage,
  names,
  divisionName,
  extras,
}: {
  readonly stage: TournamentStageView;
  readonly names: ReadonlyMap<string, EntryName>;
  readonly divisionName: string;
  readonly extras: MatchExtras;
}): React.JSX.Element {
  const t = useTranslations('tournaments.draw');
  return (
    <section
      aria-label={t('poolsLabel', { division: divisionName })}
      data-testid="tournament-pools"
      className="flex flex-col gap-3"
    >
      <h3 className="type-label">
        {stage.kind === 'round_robin'
          ? t('roundRobin')
          : stage.kind === 'swiss'
            ? t('swissRounds')
            : t('pools')}
      </h3>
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
                        <MatchCard match={match} names={names} extras={extras} />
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
  extras,
}: {
  readonly match: TournamentMatchView;
  readonly names: ReadonlyMap<string, EntryName>;
  readonly extras: MatchExtras;
}): React.JSX.Element {
  const t = useTranslations('tournaments.draw');
  const locale = useLocale();
  const detail = extras.details[match.id];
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
      {detail === undefined ? null : (
        <MatchExtrasLine detail={detail} locale={locale} zone={extras.timezone} />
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
        return label.bracket === undefined
          ? t('winnerOf', { round: label.round, match: label.match })
          : t('winnerOfIn', {
              bracket: t(`sourceBrackets.${label.bracket}`),
              round: label.round,
              match: label.match,
            });
      case 'loser':
        return label.bracket === undefined
          ? t('loserOf', { round: label.round, match: label.match })
          : t('loserOfIn', {
              bracket: t(`sourceBrackets.${label.bracket}`),
              round: label.round,
              match: label.match,
            });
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

/** A detailed match's court, time and score, when the viewer can read them. */
function MatchExtrasLine({
  detail,
  locale,
  zone,
}: {
  readonly detail: TournamentMatchDetailView;
  readonly locale: string;
  readonly zone: string;
}): React.JSX.Element | null {
  const t = useTranslations('tournaments.draw');
  const parts: string[] = [];
  if (detail.courtLabel !== null) parts.push(detail.courtLabel);
  if (detail.scheduledAt !== null) {
    parts.push(
      new Intl.DateTimeFormat(locale, {
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: zone,
      }).format(new Date(detail.scheduledAt)),
    );
  }
  if (detail.games.length > 0) parts.push(t('score', { score: scoreText(detail.games) }));
  if (parts.length === 0) return null;
  return (
    <span className="text-xs text-foreground-muted" data-testid="match-extras">
      {parts.join(' · ')}
    </span>
  );
}
