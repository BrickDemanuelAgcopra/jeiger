/**
 * The line (P81b · `RST-1`; feature map §22 row 2, "Manage queue").
 *
 * ## Waiting first, then everyone who has left in the last hours
 *
 * The API answers both in one read, in the line's order. The page splits them
 * because they answer different questions — "who is next?" and "what happened
 * this evening?" — and a host working the door should not have to scroll past
 * nine seated parties to find the two still waiting.
 *
 * ## Nothing here polls
 *
 * Live status is polled by the *guest's* page (PRD §12 q540); this one is
 * re-read when a host acts, because the queue changes when somebody acts on it
 * rather than continuously. A console that refreshed itself every few seconds
 * would move a row out from under a finger mid-press.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { isActiveWaitlistStatus } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { ReservationTabs } from '@/components/reservations/reservation-tabs';
import {
  AddWalkInForm,
  NotifyNextForm,
  WaitlistRow,
  type WaitlistCopy,
} from '@/components/reservations/waitlist-queue';
import { can } from '@/lib/membership';
import { membership } from '@/lib/server/memberships';
import { reservationSettings, waitlistLine } from '@/lib/server/restaurant';

const MANAGE = 'permission.reservation.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('tabs.waitlist') };
}

export default async function WaitlistPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, t, tRequests] = await Promise.all([
    params,
    getTranslations('reservations'),
    getTranslations('guestRequests'),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const [line, settings] = await Promise.all([
    waitlistLine(businessId),
    reservationSettings(businessId),
  ]);

  const parties = line.ok ? line.data : [];
  const active = parties.filter((party) => isActiveWaitlistStatus(party.status));
  const closed = parties.filter((party) => !isActiveWaitlistStatus(party.status));

  const copy: WaitlistCopy = {
    guestName: t('waitlist.guestName'),
    partySize: t('waitlist.partySize'),
    phone: t('waitlist.phone'),
    phoneHint: t('waitlist.phoneHint'),
    note: t('waitlist.note'),
    add: t('waitlist.add'),
    added: t('waitlist.added'),
    tableSize: t('waitlist.tableSize'),
    tableSizeHint: t('waitlist.tableSizeHint'),
    notifyNext: t('waitlist.notifyNext'),
    notified: t('waitlist.notified'),
    actions: {
      notify: t('waitlist.actions.notify'),
      seat: t('waitlist.actions.seat'),
      remove: t('waitlist.actions.remove'),
      no_show: t('waitlist.actions.no_show'),
    },
    done: t('waitlist.done'),
    saved: t('waitlist.saved'),
    position: t('waitlist.position'),
    quoted: t('waitlist.quoted'),
    noPhone: t('waitlist.noPhone'),
    statuses: {
      waiting: t('waitlist.statuses.waiting'),
      notified: t('waitlist.statuses.notified'),
      seated: t('waitlist.statuses.seated'),
      no_show: t('waitlist.statuses.no_show'),
      cancelled: t('waitlist.statuses.cancelled'),
      removed: t('waitlist.statuses.removed'),
    },
    requestsLabel: t('waitlist.requests'),
    requestLabels: Object.fromEntries(
      [...new Set(parties.flatMap((party) => party.requests))]
        .filter((key) => tRequests.has(key))
        .map((key) => [key, tRequests(key)]),
    ),
  };

  return (
    <>
      <PageHeader title={t('tabs.waitlist')} description={t('waitlist.subtitle')} />
      <ReservationTabs businessId={businessId} active="waitlist" />

      {/*
        Remote joining being closed does not stop the host adding a walk-in —
        the `waitlistOpen` switch governs the *guest's* door, not the one in
        front of the host stand. Saying which is closed avoids "the waitlist is
        off but I just added somebody to it".
      */}
      {settings.ok && !settings.data.waitlistOpen ? (
        <Panel title={t('waitlist.closed')}>
          <p className="text-sm">{t('waitlist.closedBody')}</p>
        </Panel>
      ) : null}

      <Panel title={t('waitlist.notifyNext')} description={t('waitlist.notifyNextHint')}>
        <NotifyNextForm businessId={businessId} csrfField={<CsrfField />} copy={copy} />
      </Panel>

      <Panel
        title={t('waitlist.line', { count: active.length })}
        description={t('waitlist.lineHint')}
      >
        {!line.ok ? (
          <ReadNotice reason={line.reason} />
        ) : active.length === 0 ? (
          <EmptyNotice>{t('waitlist.lineEmpty')}</EmptyNotice>
        ) : (
          <ul className="divide-y divide-border">
            {active.map((party) => (
              <li key={party.id}>
                <WaitlistRow
                  businessId={businessId}
                  party={party}
                  csrfField={<CsrfField />}
                  copy={copy}
                />
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title={t('waitlist.add')} description={t('waitlist.addHint')}>
        <AddWalkInForm businessId={businessId} csrfField={<CsrfField />} copy={copy} />
      </Panel>

      <Panel title={t('waitlist.recent')} description={t('waitlist.recentHint')}>
        {!line.ok ? (
          <ReadNotice reason={line.reason} />
        ) : closed.length === 0 ? (
          <EmptyNotice>{t('waitlist.recentEmpty')}</EmptyNotice>
        ) : (
          <ul className="divide-y divide-border">
            {closed.map((party) => (
              <li key={party.id}>
                <WaitlistRow
                  businessId={businessId}
                  party={party}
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
