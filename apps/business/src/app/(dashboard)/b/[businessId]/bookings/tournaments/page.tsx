/**
 * Bookings ▸ Tournament requests (TASK-247c, `TRN-6`, `RST-7`; PRD §12 q1412,
 * q1416, q1417).
 *
 * A tournament asks this venue to keep a round's tee times, shotgun or lanes; a
 * request is never an instant hold, because closing a stretch of the sheet is
 * the venue's decision (q1407). This page lists what was asked, by window, and
 * answers it over `GET|POST /businesses/:id/tournament-holds[/:bookingId/
 * accept|decline]`.
 *
 * A sub-page of Bookings rather than a nav node: every route it calls asks
 * `permission.reservation.manage`, the Bookings node's permission, and the
 * bookings list's wire names an event, which a tournament's booking has none
 * of — so the requests have their own list, linked from Bookings. A member
 * without the permission reads a sentence naming it. A decision lands back here
 * with `?done=accepted|declined`, read through a closed list.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { TournamentHoldActions } from '@/components/bookings/tournament-hold-actions';
import { TournamentHoldCard } from '@/components/bookings/tournament-hold-card';
import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { businessDetail } from '@/lib/server/business';
import { membership } from '@/lib/server/memberships';
import { tournamentHolds } from '@/lib/server/venue-bookings';
import { tournamentHoldActionCopy } from '@/lib/tournament-hold-copy';
import { tournamentHoldOutcomeOf } from '@/lib/tournament-holds';

const DECIDE = 'permission.reservation.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('bookings.tournaments');
  return { title: t('title') };
}

export default async function TournamentRequestsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query, t] = await Promise.all([
    params,
    searchParams,
    getTranslations('bookings.tournaments'),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, DECIDE)) return <PermissionRequired permission={DECIDE} />;

  const [holds, detail, copy] = await Promise.all([
    tournamentHolds(businessId),
    businessDetail(businessId),
    tournamentHoldActionCopy(),
  ]);
  const timezone = detail.ok ? detail.data.timezone : null;
  const done = tournamentHoldOutcomeOf(query['done']);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      {done === undefined ? null : (
        <output
          className="block rounded-md bg-surface-muted px-3 py-2 text-sm"
          data-testid="tournament-hold-done"
        >
          {t(`done.${done}`)}
        </output>
      )}

      <Panel title={t('list')} description={t('listHint')}>
        {!holds.ok ? (
          <ReadNotice reason={holds.reason} />
        ) : holds.data.length === 0 ? (
          <EmptyNotice>{t('empty')}</EmptyNotice>
        ) : (
          <ul className="divide-y divide-border">
            {holds.data.map((hold) => (
              <li key={hold.bookingId} className="space-y-3 py-4 first:pt-0 last:pb-0">
                <TournamentHoldCard hold={hold} timezone={timezone} />
                <TournamentHoldActions
                  businessId={businessId}
                  bookingId={hold.bookingId}
                  status={hold.status}
                  origin="console"
                  csrfField={<CsrfField />}
                  copy={copy}
                />
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
