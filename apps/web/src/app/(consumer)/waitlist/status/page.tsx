/**
 * A party's live status, by the link they were texted (`RST-1`, feature map
 * §22 "live status"; P81b · TASK-081b).
 *
 * ## The link is the identity
 *
 * This page is for somebody a host added at the door, who has no JEIGER
 * account at all. The token in `?t=` is the whole credential and the page
 * deliberately sends **no session** with it: a signed-in visitor following a
 * forwarded link is not necessarily the party it was sent to. It is P53's
 * invitation-link posture, for the same reason.
 *
 * ## The token is re-minted with every message
 *
 * Only the newest SMS works. An older link — one forwarded, one from the
 * "you're next" message after the "you've joined" one — reads exactly like a
 * guessed token: "this link no longer works". Telling those apart would tell
 * somebody guessing which guesses were close.
 *
 * ## `noindex` and `no-referrer`
 *
 * The token is in the URL, so the page must not be crawled and must not leak
 * its own address to anything it links to.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { LiveStatus } from '@/components/reservations/live-status';
import { csrfToken } from '@/lib/server/csrf';
import { waitlistByToken } from '@/lib/server/restaurant';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return {
    title: t('waitlist.statusTitle'),
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default async function WaitlistStatusPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [query, t] = await Promise.all([searchParams, getTranslations('reservations')]);
  const token = typeof query['t'] === 'string' ? query['t'] : undefined;

  const found = await waitlistByToken(token);

  if (found.kind !== 'ok') {
    // A sentence, never `notFound()`: somebody holding a link that has been
    // replaced needs to be told to check their newest message, not shown the
    // site's 404.
    return (
      <section className="space-y-2" data-testid="waitlist-link-dead">
        <h1 className="type-h2">{t('waitlist.statusTitle')}</h1>
        <p className="text-sm">{t('waitlist.linkDead')}</p>
      </section>
    );
  }

  const csrf = await csrfToken();

  return (
    <section className="space-y-4">
      <header className="space-y-1">
        <h1 className="type-h2">
          {t('waitlist.statusHeading', { name: found.party.businessName ?? '' })}
        </h1>
      </header>
      <LiveStatus
        party={found.party}
        csrf={csrf}
        mode="link"
        token={token}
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
