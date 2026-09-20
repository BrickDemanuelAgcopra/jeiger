/**
 * Join a restaurant's waitlist (`RST-1`, feature map §22 row 2 "Consumer":
 * "join remotely, party size, AI estimated wait"; P81b · TASK-081b).
 *
 * The summary — whether the line is open, how many are waiting and roughly how
 * long — is public, because it is the thing somebody standing outside wants to
 * know before they decide. It is the **heuristic's** answer, deliberately: a
 * model call on every page view is a per-view cost nobody decided (PRD §12
 * q539), and the model is asked once, at joining, for the quote the guest is
 * actually given.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';

import { JoinForm } from '@/components/reservations/join-form';
import { reservePath } from '@/lib/reservation-view';
import { csrfToken } from '@/lib/server/csrf';
import { loadBusinessPage } from '@/lib/server/business-page';
import { isRefused, waitlistSummary } from '@/lib/server/restaurant';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const [{ slug }, t] = await Promise.all([params, getTranslations('reservations')]);
  return { title: t('waitlist.title'), alternates: { canonical: `/biz/${slug}/waitlist` } };
}

export default async function JoinWaitlistPage({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<React.JSX.Element> {
  const [{ slug }, t, signedIn] = await Promise.all([
    params,
    getTranslations('reservations'),
    hasSessionCookie(),
  ]);

  const page = await loadBusinessPage(slug);
  const summary = await waitlistSummary(page.business.id);

  if (summary === null || isRefused(summary)) {
    return (
      <section className="space-y-3">
        <h1 className="type-h2">{t('waitlist.title')}</h1>
        <p className="text-sm" data-testid="waitlist-unavailable">
          {isRefused(summary) ? summary.message : t('waitlist.notOffered')}
        </p>
      </section>
    );
  }

  const header = (
    <header className="space-y-1">
      <h1 className="type-h2">{t('waitlist.heading', { name: summary.businessName })}</h1>
      <p className="text-sm text-foreground-muted" data-testid="waitlist-summary">
        {summary.open
          ? t('waitlist.waitingNow', {
              count: summary.partiesWaiting,
              minutes: summary.estimatedWaitMinutes ?? 0,
            })
          : t('waitlist.closed')}
      </p>
    </header>
  );

  if (!summary.open) {
    return (
      <section className="space-y-3">
        {header}
        <Link
          href={reservePath(slug) as Route}
          className="text-sm text-link underline underline-offset-2"
          data-testid="waitlist-to-reserve"
        >
          {t('waitlist.bookInstead')}
        </Link>
      </section>
    );
  }

  if (!signedIn) {
    // The summary is still shown — that is what somebody outside wants — but
    // taking a place in a line is a write, so the prompt is on the act.
    return (
      <section className="space-y-3">
        {header}
        <Link
          href={`/login?next=${encodeURIComponent(`/biz/${slug}/waitlist`)}` as Route}
          className="text-sm text-link underline underline-offset-2"
          data-testid="waitlist-signin"
        >
          {t('waitlist.signInToJoin')}
        </Link>
      </section>
    );
  }

  const csrf = await csrfToken();

  return (
    <section className="space-y-4">
      {header}
      <JoinForm
        csrf={csrf}
        businessId={page.business.id}
        maxPartySize={summary.maxPartySize}
        copy={{
          guestName: t('waitlist.guestName'),
          partySize: t('waitlist.partySize'),
          phone: t('waitlist.phone'),
          phoneHint: t('waitlist.phoneHint'),
          note: t('waitlist.note'),
          join: t('waitlist.join'),
          joining: t('waitlist.joining'),
          joined: t('waitlist.joined'),
          position: t('waitlist.position'),
          wait: t('waitlist.wait'),
          smsOn: t('waitlist.smsOn'),
          smsOff: t('waitlist.smsOff'),
          watch: t('waitlist.watch'),
        }}
      />
    </section>
  );
}
