/**
 * `/tournaments/:id/manage` — the organizer console (TASK-244e · `TRN-1`;
 * feature map §14a Business/Organizer column: create, draft, publish; division
 * builder; seeding; close registration, lock draw, cancel; staff roles).
 * Organizer consoles live in `apps/web` (q657), where the API authorises them:
 * `GET /me/tournaments/:id` answers the organizer alone, anybody else a 404.
 *
 * What draws is the contracts' machine: the details and division forms while a
 * draft (the API edits drafts only), the lifecycle buttons from
 * `TOURNAMENT_TRANSITIONS` (`lifecycleMoves`), seeds until the draw, and the
 * draw once locked. Every press is judged by the API; a refusal is worded in
 * place and the form keeps what was typed.
 *
 * TASK-244i: a draft picks its ruleset (`GET /tournament-rulesets`) and shows
 * that ruleset's rules; after publishing, a division's name and capacity stay
 * editable until the draw (`divisionEditMode`), a division is removable while it
 * holds no place (`canRemoveDivision`), the offline shares waiting for the
 * organizer are listed with Mark paid / Mark refunded (`offlineSharesToMark`),
 * and this tournament's fee bill is shown with Pay now.
 *
 * TASK-244e (the TASK-244d scoring layer, q1370): once drawn, a **Matches**
 * panel lists every match (`GET …/matches`, the staff read) by division and
 * round with its status, and draws each one's controls from its `viewer`
 * flags: schedule (court, date and time in the tournament's zone, a clash
 * named match by match), call and start, enter the score as staff, rule on a
 * reported or disputed match, correct a final result with a reason, and
 * uphold or reject a correction that waits for a ruling.
 *
 * TASK-246a (q1384): once published and until it ends, a **Shared floors**
 * panel lists the court groups the scheduler keeps apart
 * (`GET …/court-groups`) and edits them (`CourtGroupsEditor`).
 *
 * TASK-247a (q1388, q1389, q1393, q1394): a golf or bowling division, once
 * published and until it ends, carries a **Course, starts and final** panel: the
 * golf course card (`GolfCourseForm`, the stored course read from the public
 * leaderboard), and while the draw is locked or the tournament live a round's
 * start list (`StartListForm`) and, for a bowling ruleset with a stepladder,
 * seeding and scoring it (`StepladderPanel`).
 *
 * TASK-247c (q1412, q1416, q1417): while a golf or bowling tournament runs, with
 * `tournament_venue_holds` on for the viewer (`myFlagsOf`, the flag the service
 * asks), a **Venue** panel lists the tournament's requests to keep a round at a
 * course or bowling centre (`GET …/venue-holds`) with Withdraw where it still
 * stands, and asks a venue picked from the public venue search (`?venueQ=`, a
 * GET form) for a division's round (`VenueHoldPanel`).
 *
 * TASK-248a (q1402): once drawn, with `tournaments_offline_scoring` on for the
 * viewer, an **Offline scores** panel lists the queued scores kept as conflicts
 * (`GET …/offline-scores`) with Apply (a reason) and Dismiss (`OfflineConflicts`).
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge, Button } from '@jeiger/ui';
import {
  currencyDigits,
  isoToZonedLocal,
  minorToMajorString,
  type ProfilePreview,
  type TournamentEntryView,
  type TournamentGolfCourseView,
  type TournamentLeaderboardView,
} from '@jeiger/contracts';

import {
  AddStaffForm,
  CancelTournamentForm,
  DivisionForm,
  LifecycleControls,
  RemoveDivisionForm,
  RemoveStaffForm,
  SeedForm,
  TournamentDraftForm,
} from '@/components/tournaments/organizer-forms';
import { CourtGroupsEditor } from '@/components/tournaments/court-groups-editor';
import { VenueHoldPanel, type VenueHoldChoice } from '@/components/tournaments/venue-hold-panel';
import {
  GolfCourseForm,
  StartListForm,
  StepladderPanel,
} from '@/components/tournaments/aggregate-console';
import { MatchPanel } from '@/components/tournaments/match-controls';
import { OfflineConflicts } from '@/components/tournaments/offline-conflicts';
import { FeeBillsList, OfflineShareForm } from '@/components/tournaments/organizer-money';
import { RulesetSummary } from '@/components/tournaments/ruleset-summary';
import { RatingExports } from '@/components/tournaments/rating-exports';
import { TournamentDraw } from '@/components/tournaments/tournament-draw';
import { glassPanel } from '@/lib/glass';
import { startsFor } from '@/lib/tournament-aggregate-console';
import { courtGroupText } from '@/lib/tournament-court-groups';
import { VENUE_SEARCH_PARAM, venueSearchOf } from '@/lib/tournament-venue-holds';
import { gameBoxesFor, matchNamesOf, sortMatches } from '@/lib/tournament-scoring';
import {
  canRemoveDivision,
  divisionEditMode,
  hasDraw,
  isBeforeDraw,
  isInvitedByEmail,
  lifecycleMoves,
  offlineSharesToMark,
  payerName,
  tournamentHref,
  tournamentManageHref,
  type LifecycleMove,
} from '@/lib/tournament-view';
import { csrfToken } from '@/lib/server/csrf';
import { myFlagsOf } from '@/lib/server/flags';
import { profilesById } from '@/lib/server/messaging';
import {
  divisionDraw,
  divisionEntries,
  divisionLeaderboard,
  manageTournament,
  myTournamentFeeBills,
  offlineScoreConflicts,
  tournamentCourtGroups,
  tournamentMatches,
  tournamentRulesets,
  tournamentVenueHolds,
  venueSearch,
} from '@/lib/server/tournaments';

interface PageProps {
  readonly params: Promise<{ tournamentId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('tournaments.manage');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

/** TASK-245b (q1440): a table tennis tournament may hold team divisions, which play ties. */
const TABLE_TENNIS_ENTRY_KINDS = ['singles', 'doubles', 'team'] as const;

const STANDING = new Set([
  'pending_partner',
  'pending_payment',
  'offered',
  'confirmed',
  'waitlisted',
]);

export default async function ManageTournamentPage({
  params,
  searchParams,
}: PageProps): Promise<React.JSX.Element> {
  const { tournamentId } = await params;
  const query = await searchParams;
  const view = await manageTournament(tournamentId);
  if (view === null) notFound();
  const { tournament, entries, staff } = view;

  const drawn = hasDraw(tournament.status);
  const draft = tournament.status === 'draft';
  const ended =
    tournament.status === 'cancelled' ||
    tournament.status === 'completed' ||
    tournament.status === 'archived';
  const floorsOpen = !draft && !ended;
  // TASK-247a: start lists and the stepladder are made while the tournament runs.
  const running = tournament.status === 'draw_locked' || tournament.status === 'live';
  const rules = tournament.rulesetSnapshot;
  const aggregateRules =
    rules !== null && (rules.sport === 'golf' || rules.sport === 'bowling') ? rules : null;
  const divisions = tournament.divisions.toSorted((a, b) => a.ordinal - b.ordinal);
  // TASK-247c (q1417): the venue panel is drawn where the service would take a request.
  const venueHoldsOn =
    running &&
    aggregateRules !== null &&
    (await myFlagsOf(['tournament_venue_holds'])).tournament_venue_holds;
  const venueQuery = venueHoldsOn ? venueSearchOf(query[VENUE_SEARCH_PARAM]) : undefined;
  // TASK-248a (q1402): once drawn, with offline scoring on for the viewer (the flag the
  // service asks), the queued scores kept as conflicts — `undefined`: no panel.
  const offlineOn =
    drawn && (await myFlagsOf(['tournaments_offline_scoring'])).tournaments_offline_scoring;
  const [offlineConflicts, tOffline] = await Promise.all([
    offlineOn ? offlineScoreConflicts(tournament.id) : Promise.resolve(undefined),
    getTranslations('tournaments.offlineConflicts'),
  ]);
  const [
    t,
    tStatus,
    tKind,
    tFormat,
    tAdmission,
    tName,
    tAggregate,
    csrf,
    staffNames,
    draws,
    rulesets,
    bills,
    matches,
    courtGroups,
    boards,
    venueHolds,
    venueResults,
  ] = await Promise.all([
    getTranslations('tournaments.manage'),
    getTranslations('tournaments.status'),
    getTranslations('tournaments.entryKind'),
    getTranslations('tournaments.format'),
    getTranslations('tournaments.admission'),
    getTranslations('tournaments.scoring.name'),
    getTranslations('tournaments.manage.aggregate'),
    csrfToken(),
    profilesById(staff.map((member) => member.userId)).catch(
      () => new Map<string, ProfilePreview>(),
    ),
    drawn
      ? Promise.all(
          divisions.map(async (division) => ({
            divisionId: division.id,
            entries: await divisionEntries(tournament.id, division.id),
            stages: await divisionDraw(tournament.id, division.id),
          })),
        )
      : Promise.resolve([]),
    draft ? tournamentRulesets(tournament.sport) : Promise.resolve([]),
    myTournamentFeeBills(),
    drawn ? tournamentMatches(tournament.id) : Promise.resolve({ ok: true, items: [] }),
    floorsOpen ? tournamentCourtGroups(tournament.id) : Promise.resolve(null),
    floorsOpen && aggregateRules !== null
      ? Promise.all(
          divisions
            .filter((division) => division.format === 'aggregate')
            .map(async (division) => ({
              divisionId: division.id,
              board: await divisionLeaderboard(tournament.id, division.id),
            })),
        )
      : Promise.resolve([]),
    venueHoldsOn ? tournamentVenueHolds(tournament.id) : Promise.resolve({ ok: true, items: [] }),
    venueQuery === undefined ? Promise.resolve([]) : venueSearch(venueQuery),
  ]);
  const venueChoices: readonly VenueHoldChoice[] | null =
    venueResults === null
      ? null
      : venueResults.map((venue) => ({
          id: venue.id,
          name: venue.name,
          offers: venue.venueTypes.map((type) => ({ id: type.id, name: type.name })),
        }));
  const draftRuleset = rulesets.find((ruleset) => ruleset.id === tournament.rulesetId);
  const offline = offlineSharesToMark(entries);
  const thisBill =
    bills === null
      ? null
      : {
          standing: bills.standing,
          items: bills.items.filter((bill) => bill.tournamentId === tournament.id),
        };

  const moves = lifecycleMoves(tournament.status);
  const forward = moves.filter(
    (move): move is Exclude<LifecycleMove, 'cancel'> => move !== 'cancel',
  );
  const digits = currencyDigits(tournament.currency);
  const start = isoToZonedLocal(tournament.startsAt, tournament.timezone);
  const end = isoToZonedLocal(tournament.endsAt, tournament.timezone);
  const zones = Intl.supportedValuesOf('timeZone');
  const allMatches = sortMatches(matches.items);
  const matchNames = matchNamesOf(allMatches, (key, values) => tName(key, values));
  const matchDetails = Object.fromEntries(allMatches.map((match) => [match.id, match]));
  const boardOf = (divisionId: string): TournamentLeaderboardView | null =>
    boards.find((item) => item.divisionId === divisionId)?.board ?? null;
  const entriesOf = (divisionId: string): TournamentEntryView[] =>
    entries.filter((entry) => entry.divisionId === divisionId && STANDING.has(entry.admission));

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="flex flex-col gap-2">
          <p className="text-sm text-foreground-muted">{t('heading')}</p>
          <h1 className="type-h1 text-pretty">{tournament.title}</h1>
          <p>
            <Badge data-testid="manage-status" data-status={tournament.status}>
              {tStatus(tournament.status)}
            </Badge>
          </p>
        </div>
        {draft ? null : (
          <Button asChild variant="secondary" size="sm">
            <Link href={tournamentHref(tournament.id) as Route}>{t('viewPublic')}</Link>
          </Button>
        )}
      </header>

      <section
        aria-labelledby="lifecycle-heading"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="lifecycle-heading" className="type-h3">
          {t('lifecycle')}
        </h2>
        <p className="text-sm text-foreground-muted">{t(`next.${tournament.status}`)}</p>
        <LifecycleControls csrf={csrf} tournamentId={tournament.id} moves={forward} />
        {moves.includes('cancel') ? (
          <CancelTournamentForm csrf={csrf} tournamentId={tournament.id} />
        ) : null}
      </section>

      {draft ? (
        <section
          aria-labelledby="details-heading"
          className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
        >
          <h2 id="details-heading" className="type-h3">
            {t('details')}
          </h2>
          <TournamentDraftForm
            csrf={csrf}
            tournamentId={tournament.id}
            sports={[tournament.sport]}
            rulesets={rulesets}
            rulesetId={tournament.rulesetId}
            timezones={
              zones.includes(tournament.timezone) ? zones : [tournament.timezone, ...zones]
            }
            values={{
              title: tournament.title,
              description: tournament.description ?? '',
              region: tournament.region,
              currency: tournament.currency,
              timezone: tournament.timezone,
              startDate: start?.date ?? '',
              startTime: start?.time ?? '',
              endDate: end?.date ?? '',
              endTime: end?.time ?? '',
            }}
          />
          {draftRuleset === undefined ? (
            <p className="text-sm text-foreground-muted" data-testid="draft-ruleset-missing">
              {t('rulesetMissing')}
            </p>
          ) : (
            <div className="flex flex-col gap-2 border-t border-border pt-3">
              <h3 className="type-label">
                {t('rulesetHeading', { name: draftRuleset.name, version: draftRuleset.version })}
              </h3>
              <RulesetSummary rules={draftRuleset.settings} testId="draft-ruleset-rules" />
            </div>
          )}
        </section>
      ) : null}

      <section aria-labelledby="divisions-heading" className="flex flex-col gap-4">
        <h2 id="divisions-heading" className="type-h2">
          {t('divisions')}
        </h2>
        {divisions.length === 0 ? (
          <p className={glassPanel('block p-5 text-sm text-foreground-muted')}>
            {t('noDivisions')}
          </p>
        ) : null}
        {divisions.map((division) => {
          const divisionEntriesList = entriesOf(division.id);
          const draw = draws.find((item) => item.divisionId === division.id);
          const editMode = divisionEditMode(tournament.status, division);
          return (
            <article
              key={division.id}
              aria-labelledby={`manage-division-${division.id}`}
              className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
              data-testid="manage-division"
            >
              <div className="flex flex-col gap-1">
                <h3 id={`manage-division-${division.id}`} className="type-h3">
                  {division.name}
                </h3>
                <p className="flex flex-wrap gap-x-3 text-sm text-foreground-muted">
                  <span>{tKind(division.entryKind)}</span>
                  <span>{tFormat(division.format)}</span>
                  <span>
                    {t('places', { taken: division.placesTaken, capacity: division.capacity })}
                  </span>
                  {division.status === 'cancelled' ? <Badge size="sm">{t('removed')}</Badge> : null}
                </p>
              </div>
              {editMode === 'none' ? null : (
                <DivisionForm
                  csrf={csrf}
                  tournamentId={tournament.id}
                  division={division}
                  currency={tournament.currency}
                  mode={editMode}
                  {...(tournament.sport === 'table_tennis'
                    ? { teamTies: true, entryKinds: TABLE_TENNIS_ENTRY_KINDS }
                    : {})}
                  feeText={
                    division.entryFeeMinor === 0
                      ? ''
                      : minorToMajorString(division.entryFeeMinor, digits)
                  }
                />
              )}
              {canRemoveDivision(tournament.status, division) ? (
                <RemoveDivisionForm csrf={csrf} tournamentId={tournament.id} division={division} />
              ) : null}

              {draft ? null : (
                <div className="flex flex-col gap-2 border-t border-border pt-3">
                  <h4 className="type-label">{t('entrants.heading')}</h4>
                  {divisionEntriesList.length === 0 ? (
                    <p className="text-sm text-foreground-muted">{t('entrants.none')}</p>
                  ) : (
                    <ul className="flex flex-col gap-3" data-testid="manage-entrants">
                      {divisionEntriesList.map((entry) => (
                        <li
                          key={entry.id}
                          className="flex flex-col gap-1 text-sm"
                          data-admission={entry.admission}
                        >
                          <p className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold">{entry.displayName}</span>
                            {entry.members.some(isInvitedByEmail) ? (
                              <span className="text-foreground-muted">
                                {t('entrants.emailInvite')}
                              </span>
                            ) : null}
                            <Badge size="sm">{tAdmission(entry.admission)}</Badge>
                            {entry.seed === null ? null : (
                              <span className="text-foreground-muted">
                                {t('entrants.seed', { seed: entry.seed })}
                              </span>
                            )}
                          </p>
                          {isBeforeDraw(tournament.status) ? (
                            <SeedForm
                              csrf={csrf}
                              tournamentId={tournament.id}
                              entryId={entry.id}
                              entryName={entry.displayName}
                              seed={entry.seed}
                            />
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {floorsOpen && aggregateRules !== null && division.format === 'aggregate' ? (
                <section
                  aria-labelledby={`aggregate-${division.id}`}
                  className="flex flex-col gap-4 border-t border-border pt-3"
                  data-testid="manage-aggregate"
                >
                  <h4 id={`aggregate-${division.id}`} className="type-label">
                    {tAggregate('heading')}
                  </h4>
                  {aggregateRules.sport === 'golf' ? (
                    <div className="flex flex-col gap-2" data-testid="manage-course">
                      <h5 className="type-label">{tAggregate('course.heading')}</h5>
                      <p className="text-sm text-foreground-muted">{tAggregate('course.intro')}</p>
                      <CourseLine
                        course={boardOf(division.id)?.golf?.course ?? null}
                        none={tAggregate('course.none')}
                        current={(course) =>
                          tAggregate('course.current', {
                            name: course.name,
                            tee: course.tee,
                            par: course.par,
                            rating: course.courseRating.toFixed(1),
                            slope: course.slopeRating,
                          })
                        }
                      />
                      <GolfCourseForm
                        csrf={csrf}
                        tournamentId={tournament.id}
                        divisionId={division.id}
                        divisionName={division.name}
                        course={boardOf(division.id)?.golf?.course ?? null}
                        holes={aggregateRules.holes}
                      />
                    </div>
                  ) : null}
                  {running ? (
                    <div className="flex flex-col gap-2" data-testid="manage-start-list">
                      <h5 className="type-label">{tAggregate('starts.heading')}</h5>
                      <StartListForm
                        csrf={csrf}
                        tournamentId={tournament.id}
                        divisionId={division.id}
                        divisionName={division.name}
                        rounds={aggregateRules.rounds}
                        starts={startsFor(
                          aggregateRules.sport,
                          aggregateRules.sport === 'golf' ? aggregateRules.startTypes : [],
                        )}
                        teeIntervalMinutes={
                          aggregateRules.sport === 'golf' ? aggregateRules.teeIntervalMinutes : null
                        }
                        timezone={tournament.timezone}
                      />
                    </div>
                  ) : null}
                  {running &&
                  aggregateRules.sport === 'bowling' &&
                  aggregateRules.stepladderFinalists !== null ? (
                    <div className="flex flex-col gap-2" data-testid="manage-stepladder">
                      <h5 className="type-label">{tAggregate('stepladder.heading')}</h5>
                      <StepladderPanel
                        csrf={csrf}
                        tournamentId={tournament.id}
                        divisionId={division.id}
                        divisionName={division.name}
                        stepladder={boardOf(division.id)?.bowling?.stepladder ?? null}
                      />
                    </div>
                  ) : null}
                </section>
              ) : null}

              {drawn && draw !== undefined ? (
                <TournamentDraw
                  divisionName={division.name}
                  stages={draw.stages}
                  entries={draw.entries}
                  matchDetails={matchDetails}
                  timezone={tournament.timezone}
                />
              ) : null}
            </article>
          );
        })}
        {draft ? (
          <section
            aria-labelledby="add-division-heading"
            className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
          >
            <h3 id="add-division-heading" className="type-h3">
              {t('addDivision')}
            </h3>
            <DivisionForm
              csrf={csrf}
              tournamentId={tournament.id}
              currency={tournament.currency}
              feeText=""
              {...(tournament.sport === 'table_tennis'
                ? { teamTies: true, entryKinds: TABLE_TENNIS_ENTRY_KINDS }
                : {})}
            />
          </section>
        ) : null}
      </section>

      {drawn ? (
        <section
          aria-labelledby="matches-heading"
          className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
          data-testid="manage-matches"
        >
          <h2 id="matches-heading" className="type-h3">
            {t('matches.heading')}
          </h2>
          <p className="text-sm text-foreground-muted">
            {t('matches.intro', { zone: tournament.timezone })}
          </p>
          {!matches.ok ? (
            <p className="text-sm text-foreground-muted">{t('matches.unreadable')}</p>
          ) : allMatches.length === 0 ? (
            <p className="text-sm text-foreground-muted">{t('matches.none')}</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {allMatches.map((match) => (
                <li key={match.id}>
                  <MatchPanel
                    csrf={csrf}
                    tournamentId={tournament.id}
                    match={match}
                    timezone={tournament.timezone}
                    gameBoxes={gameBoxesFor(tournament.rulesetSnapshot)}
                    matchNames={matchNames}
                    console
                  />
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {floorsOpen ? (
        <section
          aria-labelledby="court-groups-heading"
          className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
          data-testid="manage-court-groups"
        >
          <h2 id="court-groups-heading" className="type-h3">
            {t('courtGroups.heading')}
          </h2>
          <p className="text-sm text-foreground-muted">{t('courtGroups.intro')}</p>
          {courtGroups === null ? (
            <p className="text-sm text-foreground-muted">{t('courtGroups.unreadable')}</p>
          ) : (
            <>
              {courtGroups.length === 0 ? (
                <p className="text-sm text-foreground-muted">{t('courtGroups.none')}</p>
              ) : (
                <ul className="flex flex-col gap-1 text-sm" data-testid="court-groups-saved">
                  {courtGroups.map((group, index) => (
                    <li key={`${String(index)}-${courtGroupText(group)}`}>
                      {courtGroupText(group)}
                    </li>
                  ))}
                </ul>
              )}
              <CourtGroupsEditor csrf={csrf} tournamentId={tournament.id} groups={courtGroups} />
            </>
          )}
        </section>
      ) : null}

      {venueHoldsOn && aggregateRules !== null ? (
        <section
          aria-labelledby="venue-holds-heading"
          className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
          data-testid="manage-venue-holds"
        >
          <h2 id="venue-holds-heading" className="type-h3">
            {t('venueHold.heading')}
          </h2>
          <VenueHoldPanel
            csrf={csrf}
            tournamentId={tournament.id}
            timezone={tournament.timezone}
            searchAction={tournamentManageHref(tournament.id)}
            divisions={divisions
              .filter((division) => division.format === 'aggregate')
              .map((division) => ({ id: division.id, name: division.name }))}
            rounds={aggregateRules.rounds}
            holds={venueHolds}
            query={venueQuery}
            choices={venueChoices}
          />
        </section>
      ) : null}

      {offlineConflicts === undefined ? null : (
        <section
          aria-labelledby="offline-conflicts-heading"
          className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
          data-testid="manage-offline-conflicts"
        >
          <h2 id="offline-conflicts-heading" className="type-h3">
            {tOffline('heading')}
          </h2>
          <OfflineConflicts
            csrf={csrf}
            tournamentId={tournament.id}
            timezone={tournament.timezone}
            conflicts={offlineConflicts}
            matchNames={matchNames}
          />
        </section>
      )}

      {draft ? null : (
        <section
          aria-labelledby="money-heading"
          className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
          data-testid="manage-money"
        >
          <h2 id="money-heading" className="type-h3">
            {t('money.heading')}
          </h2>
          <h3 className="type-label">{t('money.offline')}</h3>
          {offline.length === 0 ? (
            <p className="text-sm text-foreground-muted">{t('money.noneOffline')}</p>
          ) : (
            <ul className="flex flex-col gap-4">
              {offline.map((row) => (
                <li key={`${row.payment.id}-${row.mark}`}>
                  <OfflineShareForm
                    csrf={csrf}
                    tournamentId={tournament.id}
                    row={row}
                    payer={payerName(row.entry, row.payment)}
                  />
                </li>
              ))}
            </ul>
          )}
          <h3 className="type-label">{t('money.feeBill')}</h3>
          {thisBill === null ? (
            <p className="text-sm text-foreground-muted">{t('money.billsUnreadable')}</p>
          ) : (
            <FeeBillsList csrf={csrf} bills={thisBill} tournamentId={tournament.id} />
          )}
        </section>
      )}

      {/* TASK-248d (q1451, q1452): DUPR / USATT files for the organizer to hand on. */}
      <RatingExports tournamentId={tournament.id} sport={tournament.sport} draft={draft} />

      <section
        aria-labelledby="staff-heading"
        className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
      >
        <h2 id="staff-heading" className="type-h3">
          {t('staff.heading')}
        </h2>
        {staff.length === 0 ? (
          <p className="text-sm text-foreground-muted">{t('staff.none')}</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {staff.map((member) => {
              const name = staffNames.get(member.userId)?.displayName ?? t('staff.unnamed');
              return (
                <li key={member.userId} className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{name}</span>
                  <Badge size="sm">{t(`staff.roles.${member.role}`)}</Badge>
                  <RemoveStaffForm
                    csrf={csrf}
                    tournamentId={tournament.id}
                    userId={member.userId}
                    name={name}
                  />
                </li>
              );
            })}
          </ul>
        )}
        {tournament.status === 'cancelled' ||
        tournament.status === 'completed' ||
        tournament.status === 'archived' ? null : (
          <AddStaffForm csrf={csrf} tournamentId={tournament.id} />
        )}
      </section>
    </div>
  );
}

/** The stored course in one line, or the sentence that none is set yet. */
function CourseLine({
  course,
  none,
  current,
}: {
  readonly course: TournamentGolfCourseView | null;
  readonly none: string;
  readonly current: (course: TournamentGolfCourseView) => string;
}): React.JSX.Element {
  return (
    <p className="text-sm" data-testid="course-saved">
      {course === null ? none : current(course)}
    </p>
  );
}
