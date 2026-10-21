/**
 * `/events/:eventId/invitation` — the invitation form in-app (P53 · `CS-5`;
 * PDD §8.4: "for logged-in app users the same form appears in-app and the token
 * is bypassed via session").
 *
 * The session says who is answering: `GET /events/:id/invitation` finds the
 * account's own participant row, and anybody not on the event — or an event
 * not yet sent — is a 404, which is `notFound()` here. Needs a session (not in
 * `routes.ts`'s public list), so a signed-out visitor is sent to sign in and
 * brought back.
 *
 * Unlike the link, this page stays readable after answering: the form has no
 * actions then, and the page shows where the invitation and the event stand —
 * the question q243 leaves open for the link has an answer here. `?answered=`
 * names what was just done, because the action redirects back to this page.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { glassNotice } from '@/lib/glass';
import { AnswerForm } from '@/components/invitations/answer-form';
import { glassPanel } from '@/components/events/panels';
import { InvitationDetails } from '@/components/invitations/invitation-details';
import { eventHref, isTimeZone } from '@/lib/event-form';
import { isInvitationAction } from '@/lib/invitation-form';
import { csrfToken } from '@/lib/server/csrf';
import { myInvitation } from '@/lib/server/invitations';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('invitations');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

export default async function MyInvitationPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ eventId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ eventId }, query] = await Promise.all([params, searchParams]);
  const view = await myInvitation(eventId);
  if (view === null) notFound();

  const [t, locale, csrf] = await Promise.all([
    getTranslations('invitations'),
    getLocale(),
    csrfToken(),
  ]);
  const answered = query['answered'];
  const zone = view.timezone !== null && isTimeZone(view.timezone) ? view.timezone : 'UTC';

  return (
    <article
      className="mx-auto flex w-full max-w-3xl flex-col gap-6"
      aria-labelledby="invitation-title"
    >
      {isInvitationAction(answered) ? (
        <output className={glassNotice()} data-testid="invitation-answered">
          {t(`answered.${answered}.heading`)} {t(`answered.${answered}.body`)}
        </output>
      ) : null}

      <InvitationDetails view={view} locale={locale} now={new Date().getTime()} />

      <section aria-labelledby="invitation-answer-heading" className={glassPanel()}>
        <h2 id="invitation-answer-heading" className="type-h3">
          {t('answer.heading')}
        </h2>
        <AnswerForm
          mode="app"
          csrf={csrf}
          eventId={view.eventId}
          idempotencyKey={crypto.randomUUID()}
          form={view.form}
          timezone={zone}
          startsAt={view.startsAt}
          durationMin={view.durationMin}
          partySize={view.rows.length}
        />
      </section>

      <Button asChild variant="secondary" className="self-start">
        <Link href={eventHref(view.eventId)}>{t('toEvent')}</Link>
      </Button>
    </article>
  );
}
