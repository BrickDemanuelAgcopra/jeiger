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
 * its fee (free or a price — paid entry is TASK-244c's, so the API answers
 * `paid_entry_not_available` and the form words it), the viewer's own entry
 * with the controls `entryControlsFor` offers at the server's `now`, and, once
 * the draw is locked, its bracket or pools.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, Button, formatMoney } from '@jeiger/ui';
import type { TournamentView } from '@jeiger/contracts';

import {
  EntryPanel,
  RegisterForm,
  type PartnerChoice,
} from '@/components/tournaments/entry-controls';
import { TournamentDraw } from '@/components/tournaments/tournament-draw';
import { glassPanel } from '@/lib/glass';
import {
  entryControlsFor,
  hasDraw,
  standingEntryIn,
  tournamentHref,
  tournamentManageHref,
} from '@/lib/tournament-view';
import { csrfToken } from '@/lib/server/csrf';
import { profilesById } from '@/lib/server/messaging';
import { myProfile, profile } from '@/lib/server/profile';
import { hasSessionCookie } from '@/lib/server/session';
import { friends } from '@/lib/server/social';
import {
  divisionDraw,
  divisionEntries,
  manageTournament,
  myTournamentEntries,
  publicTournament,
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

async function organizerName(userId: string | null): Promise<string | null> {
  if (userId === null) return null;
  try {
    return (await profile(userId))?.displayName ?? null;
  } catch {
    return null;
  }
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
    locale,
    me,
    mine,
    csrf,
    organizer,
    partners,
    divisions,
  ] = await Promise.all([
    getTranslations('tournaments.page'),
    getTranslations('tournaments.status'),
    getTranslations('tournaments.sport'),
    getTranslations('tournaments.entryKind'),
    getTranslations('tournaments.format'),
    getLocale(),
    signedIn ? myProfile() : Promise.resolve(null),
    signedIn ? myTournamentEntries() : Promise.resolve({ ok: true, items: [] }),
    csrfToken(),
    organizerName(tournament.organizerUserId),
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
        })),
    ),
  ]);
  const viewerId = me?.userId ?? null;
  const myEntries = mine.items
    .filter((item) => item.entry.tournamentId === tournament.id)
    .map((item) => item.entry);
  const now = new Date().getTime();
  const rules = tournament.rulesetSnapshot;
  const isOrganizer = viewerId !== null && viewerId === tournament.organizerUserId;
  const signInHref = `/login?next=${encodeURIComponent(tournamentHref(tournament.id))}` as Route;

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
        {organizer === null ? null : (
          <p className="text-sm text-foreground-muted">{t('organizedBy', { name: organizer })}</p>
        )}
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
          <dl
            className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2"
            data-testid="tournament-rules"
          >
            <div>
              <dt className="text-foreground-muted">{t('rules.scoring')}</dt>
              <dd>{t(`rules.scoringKind.${rules.scoring}`)}</dd>
            </div>
            <div>
              <dt className="text-foreground-muted">{t('rules.games')}</dt>
              <dd>
                {t('rules.bestOf', { games: rules.gamesPerMatch })}
                {rules.finalGamesPerMatch === null
                  ? null
                  : ` · ${t('rules.finalBestOf', { games: rules.finalGamesPerMatch })}`}
              </dd>
            </div>
            <div>
              <dt className="text-foreground-muted">{t('rules.pointsToWin')}</dt>
              <dd>
                {t('rules.points', { points: rules.pointsToWin, winBy: rules.winBy })}
                {rules.pointCap === null ? null : ` · ${t('rules.cap', { cap: rules.pointCap })}`}
              </dd>
            </div>
            <div>
              <dt className="text-foreground-muted">{t('rules.matchLength')}</dt>
              <dd>{t('rules.minutes', { minutes: rules.matchMinutes })}</dd>
            </div>
          </dl>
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
        {divisions.map(({ division, entries, stages }) => {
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
                          amount: formatMoney(division.entryFeeMinor, tournament.currency, locale),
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
                </div>
              )}

              {registering && myEntry === undefined ? (
                signedIn ? (
                  <div className="flex flex-col gap-2 border-t border-border pt-3">
                    {division.entryFeeMinor > 0 ? (
                      <p className="text-xs text-foreground-muted">{t('paidSoon')}</p>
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

              {drawn ? (
                <TournamentDraw divisionName={division.name} stages={stages} entries={entries} />
              ) : null}
            </article>
          );
        })}
      </section>
    </div>
  );
}
