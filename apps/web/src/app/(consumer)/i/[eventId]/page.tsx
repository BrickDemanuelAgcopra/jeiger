/**
 * `/i/:eventId?t=` — the invitation form by link (P53 · `CS-4`, `CS-5`; PDD
 * §8.4; feature map §12, Consumer column).
 *
 * > "The public form route renders event summary, product pictures (Date
 * > Events), apportionment table and the three actions; for logged-in app users
 * > the same form appears in-app and the token is bypassed via session." — PDD §8.4
 *
 * ## Reading the link does not spend it
 *
 * `GET /i/:eventId?t=` only looks; the link is spent by the answer. So this
 * page can show the form as often as the person opens the email — P52's
 * placeholder refused to read the token for fear of spending it, and that fear
 * belonged to a design where the read redeemed it.
 *
 * ## Who is answering
 *
 * - **A signed-in participant is sent in-app.** If the session's account is on
 *   this event (`GET /events/:id/invitation` answers), the page redirects to
 *   `/events/:id/invitation` — PDD §8.4's "token is bypassed via session" — and
 *   the link stays unspent. A signed-in visitor who is *not* on the event
 *   (a forwarded link, a shared computer) answers with the link, as anybody
 *   holding it would; the session is never sent with the token.
 * - **Everyone else answers with the link**, bound to the token and the
 *   participant id the API returned for it.
 *
 * ## The four ways a link fails, each said plainly
 *
 * No token or a forged one reads as "not found" (the API gives a guesser
 * nothing to distinguish); a spent link says it was answered and where to see
 * the event; an expired one says when. None of them is `notFound()`: somebody
 * who clicked a link from an email deserves a sentence, not a 404.
 *
 * ## The token in the address bar
 *
 * The link's shape is PDD §8.4's. The page sets `referrer: no-referrer`, so
 * neither a product image on the CDN nor a link out of the page carries the URL
 * (and the token) in a `Referer` header, and it is never indexed.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { AnswerForm } from '@/components/invitations/answer-form';
import { glassPanel } from '@/components/events/panels';
import { InvitationDetails } from '@/components/invitations/invitation-details';
import { isTimeZone } from '@/lib/event-form';
import { myInvitationHref } from '@/lib/invitation-form';
import { InvitationStyleFrame } from '@/components/events/style/invitation-style-frame';
import { csrfToken } from '@/lib/server/csrf';
import { eventInvitationStyle } from '@/lib/server/events';
import { invitationByLink, myInvitation } from '@/lib/server/invitations';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('invitations');
  return {
    title: t('heading'),
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default async function InvitationLinkPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ eventId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ eventId }, query, t, locale, signedIn] = await Promise.all([
    params,
    searchParams,
    getTranslations('invitations'),
    getLocale(),
    hasSessionCookie(),
  ]);
  const token = typeof query['t'] === 'string' ? query['t'] : undefined;

  // PDD §8.4: a signed-in participant answers in-app, and the link stays unspent.
  if (signedIn && (await myInvitation(eventId)) !== null) redirect(myInvitationHref(eventId));

  const found = await invitationByLink(eventId, token);
  if (found.kind !== 'ok') {
    const state = found.kind;
    return (
      <div
        className={glassPanel({ hero: true, className: 'mx-auto w-full max-w-xl gap-4' })}
        data-testid={`invitation-${state}`}
      >
        <h1 className="type-h1">{t(`states.${state}.heading`)}</h1>
        <p className="text-sm">
          {state === 'expired' && found.expiresAt !== null
            ? t('states.expired.bodyAt', {
                when: new Intl.DateTimeFormat(locale, {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                }).format(new Date(found.expiresAt)),
              })
            : t(`states.${state}.body`)}
        </p>
        {state === 'used' && !signedIn ? (
          <p className="text-sm text-foreground-muted">
            {t('states.used.signIn')}{' '}
            <Link
              href={`/login?next=${encodeURIComponent(myInvitationHref(eventId))}`}
              className="underline underline-offset-4"
            >
              {t('signInLink')}
            </Link>
          </p>
        ) : null}
        <Button asChild variant="secondary" className="self-start">
          <Link href="/">{t('backToFeed')}</Link>
        </Button>
      </div>
    );
  }

  const { view } = found;
  // TASK-172 · `EVT-15`: the event's Invitation Style, when it has one.
  const [csrf, look] = await Promise.all([
    csrfToken(),
    eventInvitationStyle(view.eventId).then((style) => style.style),
  ]);
  const now = new Date().getTime();
  const zone = view.timezone !== null && isTimeZone(view.timezone) ? view.timezone : 'UTC';

  return (
    <article
      className="mx-auto flex w-full max-w-3xl flex-col gap-6"
      aria-labelledby="invitation-title"
    >
      {look === null ? null : (
        <InvitationStyleFrame look={look} posterLabel={t('stylePosterAlt')}>
          <p className="type-h2 [font-family:var(--invite-font)]">{t('styleInvited')}</p>
        </InvitationStyleFrame>
      )}
      <InvitationDetails view={view} locale={locale} now={now} />
      <section aria-labelledby="invitation-answer-heading" className={glassPanel()}>
        <h2 id="invitation-answer-heading" className="type-h3">
          {t('answer.heading')}
        </h2>
        <AnswerForm
          mode="link"
          csrf={csrf}
          eventId={view.eventId}
          participantId={view.participantId}
          token={token ?? ''}
          idempotencyKey={crypto.randomUUID()}
          form={view.form}
          timezone={zone}
          startsAt={view.startsAt}
          durationMin={view.durationMin}
          partySize={view.rows.length}
        />
      </section>
    </article>
  );
}
