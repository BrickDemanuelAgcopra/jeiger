/**
 * `/pay/:chargeId?t=…` — a pay link (P77 · TASK-077b · `CS-8`, `PAY-3`; feature
 * map §12 "Settlement: Pay"; ADR-085 §4).
 *
 * The link is the identity (P53): the share is read **without the session**, so
 * a payer invited by address — who has no account — can pay, and a signed-in
 * visitor who was forwarded somebody else's link is not treated as its payer.
 * Reading never pays; the token goes back to the API **in the form body**, and
 * success lands on `/pay/done`, which reads nothing and carries no token.
 *
 * The page is `noindex` and `referrer: no-referrer` (the token is in the URL),
 * and each state is a sentence: a link that is not valid, a share already
 * paid, a share that can no longer be paid, one not due yet. Every ask mints a
 * new link, so an older email's link is "not valid" — the sentence says to use
 * the newest message.
 */

import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { formatMoney } from '@jeiger/ui';
import { IdSchema } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { PayShare } from '@/components/settlements/pay-share';
import { csrfToken } from '@/lib/server/csrf';
import { stripePublishableKey } from '@/lib/server/env';
import { payLinkView } from '@/lib/server/settlements';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settlements.pay');
  return {
    title: t('title'),
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

const PAID = new Set(['paid', 'partially_refunded', 'refunded', 'disputed', 'charged_back']);
const CLOSED = new Set(['unpaid', 'cancelled']);

export default async function PayLinkPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly chargeId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ chargeId }, query, t, locale] = await Promise.all([
    params,
    searchParams,
    getTranslations('settlements.pay'),
    getLocale(),
  ]);
  const token = first(query['t']);
  const link = IdSchema.safeParse(chargeId).success
    ? await payLinkView(chargeId, token)
    : ({ kind: 'not_found' } as const);

  if (link.kind === 'not_found') {
    return (
      <div className="flex max-w-xl flex-col gap-4">
        <h1 className="type-h1">{t('title')}</h1>
        <output className="block type-body" data-testid="pay-not-found">
          {t('notFound')}
        </output>
      </div>
    );
  }

  const { view } = link;
  const amount = formatMoney(view.amount, view.currency, locale);
  const dateOf = (iso: string): string =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(iso),
    );
  const csrf = view.payable ? await csrfToken() : '';

  return (
    <div className="flex max-w-xl flex-col gap-6">
      <h1 className="type-h1">{t('title')}</h1>
      <dl
        className={glassPanel('grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 p-5 text-sm')}
        data-testid="pay-summary"
      >
        <dt>{t('event')}</dt>
        <dd>{view.eventTitle ?? t('untitled')}</dd>
        {view.venueName === null ? null : (
          <>
            <dt>{t('venue')}</dt>
            <dd>{view.venueName}</dd>
          </>
        )}
        {view.eventStartsAt === null ? null : (
          <>
            <dt>{t('when')}</dt>
            <dd>{dateOf(view.eventStartsAt)}</dd>
          </>
        )}
        <dt>{t('share')}</dt>
        <dd className="font-semibold">{t('shareValue', { pct: view.sharePct, amount })}</dd>
        {view.payBy === null || !view.payable ? null : (
          <>
            <dt>{t('payBy')}</dt>
            <dd>{dateOf(view.payBy)}</dd>
          </>
        )}
      </dl>

      {PAID.has(view.status) ? (
        <output className="block type-body" data-testid="pay-state">
          {t('alreadyPaid')}
        </output>
      ) : CLOSED.has(view.status) ? (
        <output className="block type-body" data-testid="pay-state">
          {t('closed')}
        </output>
      ) : view.status !== 'action_required' ? (
        <output className="block type-body" data-testid="pay-state">
          {t('notYet')}
        </output>
      ) : (
        <PayShare
          mode="link"
          chargeId={view.chargeId}
          token={token ?? null}
          amount={view.amount}
          currency={view.currency}
          locale={locale}
          csrf={csrf}
          publishableKey={stripePublishableKey()}
        />
      )}
    </div>
  );
}
