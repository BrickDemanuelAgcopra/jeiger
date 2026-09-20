/**
 * My live place in line (`RST-1`; P81b · TASK-081b).
 *
 * The path is `/waitlist/:partyId` because that is what
 * `RestaurantAnnouncer.statusUrl` already links every waitlist message to for
 * a guest **with** an account, and what the seeded push copy's
 * `/waitlist/{{partyId}}` deep link opens. It is not a free choice, and
 * `waitlistPartyPath` in `@jeiger/contracts` is where both sides read it from.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { LiveStatus } from '@/components/reservations/live-status';
import { csrfToken } from '@/lib/server/csrf';
import { isRefused, myWaitlistParty } from '@/lib/server/restaurant';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('waitlist.statusTitle'), robots: { index: false, follow: false } };
}

export default async function MyWaitlistPartyPage({
  params,
}: {
  readonly params: Promise<{ partyId: string }>;
}): Promise<React.JSX.Element> {
  const [{ partyId }, t] = await Promise.all([params, getTranslations('reservations')]);

  const party = await myWaitlistParty(partyId);
  // Another account's place in line is the same 404 as one that is not there:
  // which parties a restaurant is holding is nobody else's business.
  if (party === null) notFound();

  if (isRefused(party)) {
    return (
      <section className="space-y-2">
        <h1 className="type-h2">{t('waitlist.statusTitle')}</h1>
        <p className="text-sm" data-testid="waitlist-refused">
          {party.message}
        </p>
      </section>
    );
  }

  const csrf = await csrfToken();

  return (
    <section className="space-y-4">
      <header className="space-y-1">
        <h1 className="type-h2">
          {t('waitlist.statusHeading', { name: party.businessName ?? '' })}
        </h1>
      </header>
      <LiveStatus
        party={party}
        csrf={csrf}
        mode="app"
        copy={{
          waiting: t('waitlist.stateWaiting'),
          ready: t('waitlist.stateReady'),
          readyBody: t('waitlist.stateReadyBody'),
          position: t('waitlist.position'),
          ahead: t('waitlist.ahead'),
          wait: t('waitlist.wait'),
          leave: t('waitlist.leave'),
          leaving: t('waitlist.leaving'),
          gone: {
            seated: t('waitlist.goneSeated'),
            no_show: t('waitlist.goneNoShow'),
            cancelled: t('waitlist.goneCancelled'),
            removed: t('waitlist.goneRemoved'),
          },
        }}
      />
    </section>
  );
}
