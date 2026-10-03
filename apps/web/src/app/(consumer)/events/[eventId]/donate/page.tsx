/**
 * `/events/:eventId/donate` — giving to a fundraising campaign (`RSVP-5`;
 * TASK-103c; feature map §14 row 6, Consumer column; ADR-151).
 *
 * The card step of a gift, and the page the phone opens in the system browser
 * for it (q656): the totals, the donor list and pledging live on the event
 * page, natively on the phone too, because none of them takes a card.
 *
 * The three answers the campaign read can give are three different pages, as
 * for tickets: a **refusal** (the `fundraising` flag off in this country) is
 * the API's sentence; **no campaign** is "this event isn't fundraising"; a
 * campaign that is **not taking gifts** — closed, cancelled, past its deadline
 * by the server's clock — says so rather than drawing a form the API would
 * refuse. Whether Donate is offered is `fundraisingDonorActions`, the decision
 * the event page and the phone draw from.
 *
 * `?pledge=1` keeps the donor's own open pledge: the amount is filled with it
 * and the donation names it (q1037). The pledge itself is read from the API,
 * never from the address bar.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Button, formatMoney } from '@jeiger/ui';
import { fundraisingDonorActions, giftAmountText, IdSchema } from '@jeiger/contracts';

import { DonateCheckout } from '@/components/events/donate-checkout';
import { eventHref } from '@/lib/event-form';
import { donateHref } from '@/lib/giving-view';
import { csrfToken } from '@/lib/server/csrf';
import { stripePublishableKey } from '@/lib/server/env';
import { eventView } from '@/lib/server/events';
import { fundraisingView, isRefused } from '@/lib/server/giving';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('giving.donate');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function DonatePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly eventId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ eventId }, query] = await Promise.all([params, searchParams]);
  if (!IdSchema.safeParse(eventId).success) notFound();
  if (!(await hasSessionCookie())) {
    redirect(`/login?next=${encodeURIComponent(donateHref(eventId))}`);
  }

  const [t, locale, event, view, csrf] = await Promise.all([
    getTranslations('giving.donate'),
    getLocale(),
    eventView(eventId),
    fundraisingView(eventId),
    csrfToken(),
  ]);
  if (event === null) notFound();

  const campaign = view === null || isRefused(view) ? null : view.campaign;
  const actions = view === null || isRefused(view) ? [] : fundraisingDonorActions(view, new Date());
  const openPledge =
    view !== null && !isRefused(view) && view.mine?.pledge?.status === 'open'
      ? view.mine.pledge
      : null;
  const keeping = query['pledge'] === '1' && actions.includes('keepPledge') ? openPledge : null;

  let body: React.JSX.Element;
  if (view !== null && isRefused(view)) {
    body = (
      <p
        className="rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
        data-testid="donate-refused"
      >
        {view.message}
      </p>
    );
  } else if (campaign === null) {
    body = (
      <p className="text-sm text-foreground-muted" data-testid="donate-none">
        {t('none')}
      </p>
    );
  } else if (!actions.includes('donate')) {
    body = (
      <p className="text-sm text-foreground-muted" data-testid="donate-not-taking">
        {t('notTaking')}
      </p>
    );
  } else {
    body = (
      <>
        {keeping === null ? null : (
          <p className="text-sm" data-testid="donate-keeping">
            {t('keepingPledge', {
              amount: formatMoney(keeping.amountMinor, keeping.currency, locale),
            })}
          </p>
        )}
        <DonateCheckout
          csrf={csrf}
          eventId={eventId}
          currency={campaign.currency}
          locale={locale}
          publishableKey={stripePublishableKey()}
          pledge={
            keeping === null
              ? null
              : {
                  id: keeping.id,
                  amountText: giftAmountText(keeping.amountMinor, keeping.currency),
                }
          }
        />
      </>
    );
  }

  return (
    <article className="flex max-w-2xl flex-col gap-6" aria-labelledby="donate-title">
      <header className="flex flex-col gap-1">
        <h1 id="donate-title" className="type-h1">
          {t('title')}
        </h1>
        <p className="text-sm text-foreground-muted">
          {t('to', { event: event.title ?? t('untitledEvent') })}
        </p>
      </header>
      {body}
      <Button asChild variant="secondary" className="self-start">
        <Link href={eventHref(eventId)}>{t('toEvent')}</Link>
      </Button>
    </article>
  );
}
