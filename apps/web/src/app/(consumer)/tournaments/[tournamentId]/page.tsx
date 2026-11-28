/**
 * `/tournaments/:id` — a published tournament (TASK-244e · `TRN-9`, `TRN-1`;
 * feature map §14a "Read the rules on the tournament page", "Register, invite
 * partner, accept, join waitlist, withdraw", "Bracket & pool views").
 *
 * Public (`routes.ts`): every read here is `@Public()` on the API and a
 * signed-out visitor reads the page and is asked to sign in for an action. A
 * draft is a 404 to everybody but its organizer, who is sent to the console.
 *
 * The rules are the **frozen snapshot** (`rulesetSnapshot`, q1353), never the
 * ruleset row. Each division says its entry kind, places held of its capacity,
 * its fee (free or a price per player), the viewer's own entry with the
 * controls `entryControlsFor` offers at the server's `now` — and, while a paid
 * entry holds its place waiting for payment, what the viewer owes, by when and
 * the card checkout or the offline instructions (TASK-244i) — and, once the
 * draw is locked, its bracket or pools. The organizer is named from the view's
 * own `organizerName` (TASK-244i), read by the API through the profile port.
 *
 * TASK-244e (the TASK-244d scoring layer, q1370): once drawn, a pool division
 * shows its **standings** (`GET …/standings`, public), and a signed-in player
 * sees **My matches** (`GET …/matches`, their own) — opponent, court and time,
 * status, and Enter score / Confirm / Dispute as each match's `viewer` flags
 * allow. The bracket adds court, time and score for every match the viewer can
 * read in detail.
 *
 * TASK-247 (q1387–q1394): a golf or bowling division (`aggregate`) draws no
 * bracket — it shows its **leaderboard** (`GET …/leaderboard`, public) and, to
 * staff and its players, the cards they may record (`GET …/scorecards`).
 *
 * TASK-248 (q1396): a Swiss division shows its standings with tie-breaks
 * (`GET …/swiss`, public) instead of pool standings, its rounds in the draw,
 * and to its organizer the press that pairs the next round.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, Button, formatMoney } from '@jeiger/ui';
import { teamRulesOf, tournamentRosterActions, type TournamentView } from '@jeiger/contracts';

import {
  EntryPanel,
  RegisterForm,
  type PartnerChoice,
} from '@/components/tournaments/entry-controls';
import { AggregateLeaderboard } from '@/components/tournaments/aggregate-leaderboard';
import { EntryPayment } from '@/components/tournaments/entry-payment';
import { MatchPanel } from '@/components/tournaments/match-controls';
import { RosterPanel } from '@/components/tournaments/roster-controls';
import { RulesetSummary } from '@/components/tournaments/ruleset-summary';
import { ScorecardPanel } from '@/components/tournaments/scorecard-controls';
import { GolfMatchCard } from '@/components/tournaments/golf-match-card';
import { TeamTieCard } from '@/components/tournaments/team-tie-card';
import { SwissStandings } from '@/components/tournaments/swiss-standings';
import { RotatingStandings } from '@/components/tournaments/rotating-standings';
import { TournamentDraw } from '@/components/tournaments/tournament-draw';
import { TournamentStandings } from '@/components/tournaments/tournament-standings';
import { glassPanel } from '@/lib/glass';
import { gameBoxesFor, matchesIPlay, matchNamesOf } from '@/lib/tournament-scoring';
import {
  entryControlsFor,
  hasDraw,
  standingEntryIn,
  tournamentHref,
  tournamentManageHref,
} from '@/lib/tournament-view';
import { csrfToken } from '@/lib/server/csrf';
import { profilesById } from '@/lib/server/messaging';
import { stripePublishableKey } from '@/lib/server/env';
import { myProfile } from '@/lib/server/profile';
import { hasSessionCookie } from '@/lib/server/session';
import { friends } from '@/lib/server/social';
import {
  divisionDraw,
  divisionEntries,
  divisionLeaderboard,
  divisionScorecards,
  golfMatchCard,
  teamTie,
  divisionStandings,
  divisionSwiss,
  divisionRotating,
  manageTournament,
  myTournamentEntries,
  publicTournament,
  tournamentMatches,
} from '@/lib/server/tournaments';

interface PageProps {
  readonly params: Promise<{ tournamentId: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { tournamentId } = await params;
  const tournament = await publicTournament(tournamentId).catch(() => null);
  return tournament === null ? {} : { title: tournament.title };
}

function formatWindow(tournament: TournamentView, locale: string): string {
  const format = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: tournament.timezone,
  });
  return format.formatRange(new Date(tournament.startsAt), new Date(tournament.endsAt));
}

/** The viewer's friends, by name, for the doubles partner picker. */
async function partnerChoices(): Promise<PartnerChoice[]> {
  try {
    const list = await friends();
    if (list.kind !== 'ok') return [];
    const accepted = list.items.filter((friend) => friend.state === 'accepted');
    const names = await profilesById(accepted.map((friend) => friend.userId));
    return accepted.flatMap((friend) => {
      const name = names.get(friend.userId)?.displayName;
      return name === null || name === undefined ? [] : [{ userId: friend.userId, name }];
    });
  } catch {
    return [];
  }
}

export default async function TournamentPage({ params }: PageProps): Promise<React.JSX.Element> {
  const { tournamentId } = await params;
  const signedIn = await hasSessionCookie();
  const tournament = await publicTournament(tournamentId);
  if (tournament === null) {
    // A draft is the organizer's alone: their console is where it is read.
    if (signedIn && (await manageTournament(tournamentId)) !== null) {
      redirect(tournamentManageHref(tournamentId));
    }
    notFound();
  }

  const registering = tournament.status === 'registration_open';
  const drawn = hasDraw(tournament.status);
  const [
    t,
    tStatus,
    tSport,
    tKind,
    tFormat,
    tName,
    locale,
    me,
    mine,
    csrf,
    partners,
    divisions,
    matches,
  ] = await Promise.all([
    getTranslations('tournaments.page'),
    getTranslations('tournaments.status'),
    getTranslations('tournaments.sport'),
    getTranslations('tournaments.entryKind'),
    getTranslations('tournaments.format'),
    getTranslations('tournaments.scoring.name'),
    getLocale(),
    signedIn ? myProfile() : Promise.resolve(null),
    signedIn ? myTournamentEntries() : Promise.resolve({ ok: true, items: [] }),
    csrfToken(),
    signedIn && registering && tournament.divisions.some((d) => d.entryKind === 'doubles')
      ? partnerChoices()
      : Promise.resolve([]),
    Promise.all(
      tournament.divisions
        .filter((division) => division.status !== 'cancelled')
        .toSorted((a, b) => a.ordinal - b.ordinal)
        .map(async (division) => ({
          division,
          entries: drawn ? await divisionEntries(tournament.id, division.id) : [],
          stages: drawn ? await divisionDraw(tournament.id, division.id) : [],
          // Standings exist for a stage of pools; a knockout division has none, and a golf or
          // bowling division (TASK-247) has a leaderboard of its cards instead.
          standings:
            drawn &&
            division.format !== 'single_elimination' &&
            division.format !== 'double_elimination' &&
            division.format !== 'aggregate' &&
            division.format !== 'swiss' &&
            division.format !== 'rotating_partners'
              ? await divisionStandings(tournament.id, division.id)
              : undefined,
          // TASK-248a: a rotating-partner division's games of four and individual standings.
          rotating:
            drawn && division.format === 'rotating_partners'
              ? await divisionRotating(tournament.id, division.id)
              : undefined,
          // TASK-248: a Swiss division's standings carry its tie-breaks.
          swiss:
            drawn && division.format === 'swiss'
              ? await divisionSwiss(tournament.id, division.id)
              : undefined,
          leaderboard:
            drawn && division.format === 'aggregate'
              ? await divisionLeaderboard(tournament.id, division.id)
              : undefined,
          scorecards:
            signedIn && drawn && division.format === 'aggregate'
              ? await divisionScorecards(tournament.id, division.id)
              : null,
        })),
    ),
    signedIn && drawn ? tournamentMatches(tournament.id) : Promise.resolve({ ok: true, items: [] }),
  ]);
  const viewerId = me?.userId ?? null;
  const myEntries = mine.items
    .filter((item) => item.entry.tournamentId === tournament.id)
    .map((item) => item.entry);
  const now = new Date().getTime();
  const rules = tournament.rulesetSnapshot;
  const isOrganizer = viewerId !== null && viewerId === tournament.organizerUserId;
  const signInHref = `/login?next=${encodeURIComponent(tournamentHref(tournament.id))}` as Route;
  const publishableKey = stripePublishableKey();
  const myMatches = matchesIPlay(matches.items);
  // TASK-247b (q1408): a golf knockout's matches each keep a hole-by-hole card.
  const golfCards = new Map(
    tournament.sport === 'golf' && rules?.sport === 'golf' && rules.matchPlay !== undefined
      ? (
          await Promise.all(
            myMatches.map(
              async (match) => [match.id, await golfMatchCard(tournament.id, match.id)] as const,
            ),
          )
        ).flatMap(([id, card]) => (card === null ? [] : [[id, card] as const]))
      : [],
  );
  // TASK-245b (q1441): a table tennis team division's matches are ties of rubbers.
  const tieDivisions = new Set(
    tournament.divisions
      .filter((division) => division.formatSettings.teamTie !== undefined)
      .map((division) => division.id),
  );
  const ties = new Map(
    (
      await Promise.all(
        myMatches
          .filter((match) => tieDivisions.has(match.divisionId))
          .map(async (match) => [match.id, await teamTie(tournament.id, match.id)] as const),
      )
    ).flatMap(([id, tie]) => (tie === null ? [] : [[id, tie] as const])),
  );
  const matchNames = matchNamesOf(matches.items, (key, values) => tName(key, values));
  const matchDetails = Object.fromEntries(matches.items.map((match) => [match.id, match]));

  return (
    <div className="flex flex-col gap-6">
      <header className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}>
        <p className="flex flex-wrap items-center gap-2 text-sm text-foreground-muted">
          <span>{tSport(tournament.sport)}</span>
          <Badge size="sm" data-testid="tournament-status" data-status={tournament.status}>
            {tStatus(tournament.status)}
          </Badge>
        </p>
        <h1 className="type-h1 text-pretty">{tournament.title}</h1>
        <p className="text-sm">{formatWindow(tournament, locale)}</p>
        <p className="text-sm text-foreground-muted" data-testid="tournament-organizer">
          {tournament.organizerName === null
            ? t('organizedByUnknown')
            : t('organizedBy', { name: tournament.organizerName })}
        </p>
        {tournament.description === null ? null : (
          <p className="whitespace-pre-line text-sm">{tournament.description}</p>
        )}
        {isOrganizer ? (
          <div>
            <Button asChild variant="secondary" size="sm">
              <Link href={tournamentManageHref(tournament.id) as Route}>{t('manage')}</Link>
            </Button>
          </div>
        ) : null}
      </header>

      {rules === null ? null : (
        <section
          aria-labelledby="rules-heading"
          className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
        >
          <h2 id="rules-heading" className="type-h3">
            {t('rules.heading')}
          </h2>
          <RulesetSummary rules={rules} />
        </section>
      )}

      {myMatches.length === 0 ? null : (
        <section
          aria-labelledby="my-matches-heading"
          className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
          data-testid="tournament-my-matches"
        >
          <h2 id="my-matches-heading" className="type-h3">
            {t('myMatches')}
          </h2>
          <ul className="flex flex-col gap-3">
            {myMatches.map((match) => (
              <li key={match.id}>
                <MatchPanel
                  csrf={csrf}
                  tournamentId={tournament.id}
                  match={match}
                  timezone={tournament.timezone}
                  gameBoxes={gameBoxesFor(rules)}
                  matchNames={matchNames}
                />
                <GolfMatchCard
                  csrf={csrf}
                  tournamentId={tournament.id}
                  card={golfCards.get(match.id)}
                />
                <TeamTieCard
                  csrf={csrf}
                  tournamentId={tournament.id}
                  tie={ties.get(match.id)}
                  gameBoxes={gameBoxesFor(rules)}
                />
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="divisions-heading" className="flex flex-col gap-4">
        <h2 id="divisions-heading" className="type-h2">
          {t('divisions')}
        </h2>
        {divisions.length === 0 ? (
          <p className={glassPanel('block p-5 text-sm text-foreground-muted')}>
            {t('noDivisions')}
          </p>
        ) : null}
        {divisions.map(
          ({ division, entries, stages, standings, swiss, rotating, leaderboard, scorecards }) => {
            const myEntry = standingEntryIn(myEntries, division.id);
            const full = division.placesTaken >= division.capacity;
            return (
              <article
                key={division.id}
                aria-labelledby={`division-${division.id}`}
                className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
                data-testid="tournament-division"
              >
                <div className="flex flex-col gap-1">
                  <h3 id={`division-${division.id}`} className="type-h3">
                    {division.name}
                  </h3>
                  <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-foreground-muted">
                    <span>{tKind(division.entryKind)}</span>
                    <span>{tFormat(division.format)}</span>
                    <span>
                      {t('places', { taken: division.placesTaken, capacity: division.capacity })}
                    </span>
                    {division.waitlisted > 0 ? (
                      <span>{t('waitlisted', { count: division.waitlisted })}</span>
                    ) : null}
                    <span data-testid="division-fee">
                      {division.entryFeeMinor === 0
                        ? t('free')
                        : t('fee', {
                            amount: formatMoney(
                              division.entryFeeMinor,
                              tournament.currency,
                              locale,
                            ),
                          })}
                    </span>
                  </p>
                </div>

                {myEntry === undefined ? null : (
                  <div className="flex flex-col gap-2 border-t border-border pt-3">
                    <h4 className="type-label">{t('yourEntry')}</h4>
                    <EntryPanel
                      csrf={csrf}
                      tournamentId={tournament.id}
                      entry={myEntry}
                      controls={entryControlsFor(myEntry, viewerId, tournament.status, now)}
                      timezone={tournament.timezone}
                    />
                    {division.entryKind === 'team' && viewerId !== null ? (
                      <RosterPanel
                        csrf={csrf}
                        tournamentId={tournament.id}
                        entry={myEntry}
                        actions={tournamentRosterActions(
                          myEntry,
                          viewerId,
                          tournament.status,
                          new Date(now),
                        )}
                        rules={rules === null ? null : teamRulesOf(rules)}
                        nowMs={now}
                      />
                    ) : null}
                    <EntryPayment
                      csrf={csrf}
                      tournamentId={tournament.id}
                      entry={myEntry}
                      viewerId={viewerId}
                      timezone={tournament.timezone}
                      publishableKey={publishableKey}
                    />
                  </div>
                )}

                {registering && myEntry === undefined ? (
                  signedIn ? (
                    <div className="flex flex-col gap-2 border-t border-border pt-3">
                      {division.entryFeeMinor > 0 ? (
                        <p className="text-xs text-foreground-muted">{t('paidNote')}</p>
                      ) : null}
                      <RegisterForm
                        csrf={csrf}
                        tournamentId={tournament.id}
                        divisionId={division.id}
                        divisionName={division.name}
                        entryKind={division.entryKind}
                        full={full}
                        friends={partners}
                      />
                    </div>
                  ) : (
                    <p className="text-sm">
                      <Link href={signInHref} className="underline underline-offset-4">
                        {t('signInToRegister')}
                      </Link>
                    </p>
                  )
                ) : null}

                {!registering && !drawn && tournament.status !== 'cancelled' ? (
                  <p className="text-sm text-foreground-muted">
                    {t(`closedNote.${tournament.status}`)}
                  </p>
                ) : null}

                {standings === undefined ? null : (
                  <TournamentStandings divisionName={division.name} standings={standings} />
                )}

                {swiss === undefined ? null : (
                  <SwissStandings
                    csrf={csrf}
                    tournamentId={tournament.id}
                    divisionId={division.id}
                    divisionName={division.name}
                    swiss={swiss}
                    canPair={isOrganizer}
                  />
                )}

                {rotating === undefined ? null : (
                  <RotatingStandings
                    csrf={csrf}
                    tournamentId={tournament.id}
                    divisionId={division.id}
                    divisionName={division.name}
                    rotating={rotating}
                    canGenerate={isOrganizer}
                  />
                )}

                {leaderboard === undefined ? null : (
                  <AggregateLeaderboard divisionName={division.name} leaderboard={leaderboard} />
                )}

                {scorecards === null ? null : (
                  <ScorecardPanel
                    csrf={csrf}
                    tournamentId={tournament.id}
                    cards={scorecards}
                    timezone={tournament.timezone}
                  />
                )}

                {/* TASK-248a: a rotating division's games of four are drawn by its own panel. */}
                {drawn &&
                division.format !== 'aggregate' &&
                division.format !== 'rotating_partners' ? (
                  <TournamentDraw
                    divisionName={division.name}
                    stages={stages}
                    entries={entries}
                    matchDetails={matchDetails}
                    timezone={tournament.timezone}
                  />
                ) : null}
              </article>
            );
          },
        )}
      </section>
    </div>
  );
}
