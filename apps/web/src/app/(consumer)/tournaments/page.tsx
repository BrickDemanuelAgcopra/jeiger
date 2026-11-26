/**
 * `/tournaments` — the tournaments this account organizes and the entries it is
 * on (TASK-244e · `TRN-1`, `TRN-9`; feature map §14a). Create is drawn by
 * `can('tournament.create')`: allowed → Create, `plan`/`quota` → an upgrade
 * prompt, any other step → nothing (PRD §5.3; `gateOutcome`).
 *
 * An invited partner's answer is here too, so an invitation is never only on a
 * page somebody has to be sent a link to.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTimeZone, getTranslations } from 'next-intl/server';
import { Badge, Button, Icon } from '@jeiger/ui';

import { EntryPanel } from '@/components/tournaments/entry-controls';
import { glassPanel } from '@/lib/glass';
import {
  entryControlsFor,
  NEW_TOURNAMENT_PATH,
  tournamentHref,
  tournamentManageHref,
} from '@/lib/tournament-view';
import { gate } from '@/lib/server/can';
import { csrfToken } from '@/lib/server/csrf';
import { myProfile } from '@/lib/server/profile';
import { hasSessionCookie } from '@/lib/server/session';
import { myOrganizedTournaments, myTournamentEntries } from '@/lib/server/tournaments';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('tournaments.list');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

export default async function TournamentsPage(): Promise<React.JSX.Element> {
  if (!(await hasSessionCookie())) redirect(`/login?next=${encodeURIComponent('/tournaments')}`);

  const [t, tStatus, create, organized, entries, me, csrf, timeZone] = await Promise.all([
    getTranslations('tournaments.list'),
    getTranslations('tournaments.status'),
    gate('tournament.create'),
    myOrganizedTournaments(),
    myTournamentEntries(),
    myProfile(),
    csrfToken(),
    getTimeZone(),
  ]);
  const viewerId = me?.userId ?? null;
  const now = new Date().getTime();

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="flex flex-col gap-2">
          <h1 className="type-h1 text-pretty">{t('heading')}</h1>
          <p className="text-foreground-muted">{t('intro')}</p>
        </div>
        {create === 'allow' ? (
          <Button asChild size="sm">
            <Link href={NEW_TOURNAMENT_PATH}>
              <Icon name="calendar-plus" />
              {t('create')}
            </Link>
          </Button>
        ) : null}
      </div>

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
              </li>
            ))}
          </ul>
        )}
      </section>

      {organized.ok && organized.items.length === 0 && create !== 'allow' ? null : (
        <section
          aria-labelledby="organized-heading"
          className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
        >
          <h2 id="organized-heading" className="type-h3">
            {t('organizing')}
          </h2>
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
      )}
    </div>
  );
}
