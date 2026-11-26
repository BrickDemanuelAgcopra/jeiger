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
} from '@jeiger/contracts';

import {
  AddStaffForm,
  CancelTournamentForm,
  DivisionForm,
  LifecycleControls,
  RemoveStaffForm,
  SeedForm,
  TournamentDraftForm,
} from '@/components/tournaments/organizer-forms';
import { TournamentDraw } from '@/components/tournaments/tournament-draw';
import { glassPanel } from '@/lib/glass';
import {
  hasDraw,
  isBeforeDraw,
  lifecycleMoves,
  tournamentHref,
  type LifecycleMove,
} from '@/lib/tournament-view';
import { csrfToken } from '@/lib/server/csrf';
import { profilesById } from '@/lib/server/messaging';
import { divisionDraw, divisionEntries, manageTournament } from '@/lib/server/tournaments';

interface PageProps {
  readonly params: Promise<{ tournamentId: string }>;
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('tournaments.manage');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

const STANDING = new Set([
  'pending_partner',
  'pending_payment',
  'offered',
  'confirmed',
  'waitlisted',
]);

export default async function ManageTournamentPage({
  params,
}: PageProps): Promise<React.JSX.Element> {
  const { tournamentId } = await params;
  const view = await manageTournament(tournamentId);
  if (view === null) notFound();
  const { tournament, entries, staff } = view;

  const drawn = hasDraw(tournament.status);
  const draft = tournament.status === 'draft';
  const divisions = tournament.divisions.toSorted((a, b) => a.ordinal - b.ordinal);
  const [t, tStatus, tKind, tFormat, tAdmission, csrf, staffNames, draws] = await Promise.all([
    getTranslations('tournaments.manage'),
    getTranslations('tournaments.status'),
    getTranslations('tournaments.entryKind'),
    getTranslations('tournaments.format'),
    getTranslations('tournaments.admission'),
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
  ]);

  const moves = lifecycleMoves(tournament.status);
  const forward = moves.filter(
    (move): move is Exclude<LifecycleMove, 'cancel'> => move !== 'cancel',
  );
  const digits = currencyDigits(tournament.currency);
  const start = isoToZonedLocal(tournament.startsAt, tournament.timezone);
  const end = isoToZonedLocal(tournament.endsAt, tournament.timezone);
  const zones = Intl.supportedValuesOf('timeZone');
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
                </p>
              </div>
              {draft ? (
                <DivisionForm
                  csrf={csrf}
                  tournamentId={tournament.id}
                  division={division}
                  currency={tournament.currency}
                  feeText={
                    division.entryFeeMinor === 0
                      ? ''
                      : minorToMajorString(division.entryFeeMinor, digits)
                  }
                />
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

              {drawn && draw !== undefined ? (
                <TournamentDraw
                  divisionName={division.name}
                  stages={draw.stages}
                  entries={draw.entries}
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
            />
          </section>
        ) : null}
      </section>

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
