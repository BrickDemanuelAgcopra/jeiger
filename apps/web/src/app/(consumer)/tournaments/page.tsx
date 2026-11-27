/**
 * `/tournaments` — open tournaments for anybody, then the tournaments this
 * account organizes and the entries it is on (TASK-244e · `TRN-1`, `TRN-9`;
 * TASK-244i; feature map §14a). Create is drawn by `can('tournament.create')`:
 * allowed → Create, `plan`/`quota` → an upgrade prompt, any other step →
 * nothing (PRD §5.3; `gateOutcome`).
 *
 * TASK-244i: the page is public (`routes.ts`). "Open tournaments" is
 * `GET /tournaments?open=true` — published tournaments taking entries, soonest
 * first, only those whose sport is switched on for the visitor — filtered by
 * sport through a GET form (no script needed) and paged by the API's keyset
 * cursor ("More"). The account's own sections draw only with a session.
 *
 * An invited partner's answer is here too, so an invitation is never only on a
 * page somebody has to be sent a link to; so is a held place's payment, and the
 * organizer's fee bills (TASK-244h) with Pay now.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { getLocale, getTimeZone, getTranslations } from 'next-intl/server';
import { Badge, Button, Icon, Select } from '@jeiger/ui';
import type { TournamentView } from '@jeiger/contracts';

import { EntryPanel } from '@/components/tournaments/entry-controls';
import { EntryPayment } from '@/components/tournaments/entry-payment';
import { FeeBillsList } from '@/components/tournaments/organizer-money';
import { glassPanel } from '@/lib/glass';
import {
  BROWSABLE_SPORTS,
  browseFilterOf,
  browseHref,
  entryControlsFor,
  NEW_TOURNAMENT_PATH,
  CIRCUITS_PATH,
  TOURNAMENTS_PATH,
  tournamentHref,
  tournamentManageHref,
} from '@/lib/tournament-view';
import { gate } from '@/lib/server/can';
import { csrfToken } from '@/lib/server/csrf';
import { stripePublishableKey } from '@/lib/server/env';
import { myProfile } from '@/lib/server/profile';
import { hasSessionCookie } from '@/lib/server/session';
import {
  browseOpenTournaments,
  myOrganizedTournaments,
  myTournamentEntries,
  myTournamentFeeBills,
} from '@/lib/server/tournaments';

interface PageProps {
  readonly searchParams: Promise<{ sport?: string | string[]; cursor?: string | string[] }>;
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('tournaments.list');
  return { title: t('heading') };
}

function startsOn(tournament: TournamentView, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: tournament.timezone,
  }).format(new Date(tournament.startsAt));
}

export default async function TournamentsPage({
  searchParams,
}: PageProps): Promise<React.JSX.Element> {
  const filter = browseFilterOf(await searchParams);
  const signedIn = await hasSessionCookie();
  const [t, tSport, locale, open] = await Promise.all([
    getTranslations('tournaments.list'),
    getTranslations('tournaments.sport'),
    getLocale(),
    browseOpenTournaments(filter),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="type-h1 text-pretty">{t('heading')}</h1>
        <p className="text-foreground-muted">{signedIn ? t('intro') : t('introVisitor')}</p>
      </div>

      <section
        aria-labelledby="open-heading"
        className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
        data-testid="open-tournaments"
      >
        <h2 id="open-heading" className="type-h3">
          {t('open.heading')}
        </h2>
        <form
          method="get"
          action={TOURNAMENTS_PATH}
          className="flex flex-wrap items-end gap-2"
          aria-label={t('open.filterLabel')}
        >
          <Select
            name="sport"
            label={t('open.sport')}
            defaultValue={filter.sport ?? ''}
            containerClassName="w-56"
            options={[
              { value: '', label: t('open.anySport') },
              ...BROWSABLE_SPORTS.map((sport) => ({ value: sport, label: tSport(sport) })),
            ]}
          />
          <Button type="submit" size="sm" variant="secondary">
            {t('open.filter')}
          </Button>
        </form>
        {open === null ? (
          <p className="text-sm text-foreground-muted">{t('couldNotRead')}</p>
        ) : open.items.length === 0 ? (
          <p className="text-sm text-foreground-muted">{t('open.none')}</p>
        ) : (
          <ul className="flex flex-col gap-3" data-testid="open-tournament-list">
            {open.items.map((tournament) => (
              <li
                key={tournament.id}
                className="flex flex-col gap-1 border-t border-border pt-3 text-sm first:border-t-0 first:pt-0"
                data-testid="open-tournament"
              >
                <p className="flex flex-wrap items-center gap-2">
                  <Link
                    href={tournamentHref(tournament.id) as Route}
                    className="font-semibold underline underline-offset-4"
                  >
                    {tournament.title}
                  </Link>
                  <Badge size="sm">{tSport(tournament.sport)}</Badge>
                </p>
                <p className="text-foreground-muted">
                  {t('open.when', {
                    date: startsOn(tournament, locale),
                    region: tournament.region,
                    divisions: tournament.divisions.filter(
                      (division) => division.status === 'active',
                    ).length,
                  })}
                  {tournament.organizerName === null
                    ? null
                    : ` · ${t('open.by', { name: tournament.organizerName })}`}
                </p>
              </li>
            ))}
          </ul>
        )}
        {open?.nextCursor == null ? null : (
          <p className="text-sm">
            <Link
              href={browseHref({ ...filter, cursor: open.nextCursor }) as Route}
              className="underline underline-offset-4"
              data-testid="open-tournaments-more"
            >
              {t('open.more')}
            </Link>
          </p>
        )}
      </section>

      {signedIn ? (
        <AccountSections />
      ) : (
        <p className={glassPanel('block p-5 text-sm')}>
          <Link
            href={`/login?next=${encodeURIComponent(TOURNAMENTS_PATH)}` as Route}
            className="underline underline-offset-4"
          >
            {t('signIn')}
          </Link>{' '}
          {t('signInWhy')}
        </p>
      )}
    </div>
  );
}

/** The signed-in half: create, entries (with payment), organized tournaments, fee bills. */
async function AccountSections(): Promise<React.JSX.Element> {
  const [t, tStatus, create, organized, entries, me, csrf, timeZone, bills] = await Promise.all([
    getTranslations('tournaments.list'),
    getTranslations('tournaments.status'),
    gate('tournament.create'),
    myOrganizedTournaments(),
    myTournamentEntries(),
    myProfile(),
    csrfToken(),
    getTimeZone(),
    myTournamentFeeBills(),
  ]);
  const viewerId = me?.userId ?? null;
  const now = new Date().getTime();
  const publishableKey = stripePublishableKey();
  const organizing = !(organized.ok && organized.items.length === 0 && create !== 'allow');

  return (
    <>
      {create === 'allow' ? (
        <div>
          <Button asChild size="sm">
            <Link href={NEW_TOURNAMENT_PATH}>
              <Icon name="calendar-plus" />
              {t('create')}
            </Link>
          </Button>
        </div>
      ) : null}

      {create === 'upgrade' ? (
        <p className={glassPanel('block p-5 text-sm')} data-testid="tournament-upgrade">
          {t('upgrade')}{' '}
          <Link href="/plans" className="underline underline-offset-4">
            {t('upgradeLink')}
          </Link>
        </p>
      ) : null}

      <section
        aria-labelledby="entries-heading"
        className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
      >
        <h2 id="entries-heading" className="type-h3">
          {t('entries')}
        </h2>
        {!entries.ok ? (
          <p className="text-sm text-foreground-muted">{t('couldNotRead')}</p>
        ) : entries.items.length === 0 ? (
          <p className="text-sm text-foreground-muted">{t('noneEntered')}</p>
        ) : (
          <ul className="flex flex-col gap-4" data-testid="my-tournament-entries">
            {entries.items.map((item) => (
              <li
                key={item.entry.id}
                className="flex flex-col gap-2 border-t border-border pt-3 first:border-t-0 first:pt-0"
              >
                <p className="text-sm">
                  <Link
                    href={tournamentHref(item.entry.tournamentId) as Route}
                    className="font-semibold underline underline-offset-4"
                  >
                    {item.tournamentTitle}
                  </Link>{' '}
                  · {item.divisionName} <Badge size="sm">{tStatus(item.tournamentStatus)}</Badge>
                </p>
                <EntryPanel
                  csrf={csrf}
                  tournamentId={item.entry.tournamentId}
                  entry={item.entry}
                  controls={entryControlsFor(item.entry, viewerId, item.tournamentStatus, now)}
                  timezone={timeZone}
                />
                <EntryPayment
                  csrf={csrf}
                  tournamentId={item.entry.tournamentId}
                  entry={item.entry}
                  viewerId={viewerId}
                  timezone={timeZone}
                  publishableKey={publishableKey}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      {organizing ? (
        <section
          aria-labelledby="organized-heading"
          className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
        >
          <h2 id="organized-heading" className="type-h3">
            {t('organizing')}
          </h2>
          {/* TASK-248a: the organizer's season circuits (the API answers none while circuits are off). */}
          <p className="text-sm">
            <Link href={CIRCUITS_PATH} prefetch={false}>
              {t('circuits')}
            </Link>
          </p>
          {!organized.ok ? (
            <p className="text-sm text-foreground-muted">{t('couldNotRead')}</p>
          ) : organized.items.length === 0 ? (
            <p className="text-sm text-foreground-muted">{t('noneOrganized')}</p>
          ) : (
            <ul className="flex flex-col gap-2" data-testid="organized-tournaments">
              {organized.items.map((tournament) => (
                <li key={tournament.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <Link
                    href={tournamentManageHref(tournament.id) as Route}
                    className="font-semibold underline underline-offset-4"
                  >
                    {tournament.title}
                  </Link>
                  <Badge size="sm">{tStatus(tournament.status)}</Badge>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {bills === null || (bills.items.length === 0 && bills.standing === 'good') ? null : (
        <section
          aria-labelledby="fee-bills-heading"
          className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
        >
          <h2 id="fee-bills-heading" className="type-h3">
            {t('feeBills')}
          </h2>
          <FeeBillsList csrf={csrf} bills={bills} />
        </section>
      )}
    </>
  );
}
