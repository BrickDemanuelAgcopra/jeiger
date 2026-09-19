/**
 * `/settlements/:chargeId` — pay your share in the app (P77 · TASK-077b ·
 * `CS-8`). The page a push or an inbox notice opens: those never carry the pay
 * link's token (the P46 rule), so the session says whose share it is and a
 * share that is not yours is a 404.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';
import { IdSchema } from '@jeiger/contracts';

import { PayShare } from '@/components/settlements/pay-share';
import { csrfToken } from '@/lib/server/csrf';
import { stripePublishableKey } from '@/lib/server/env';
import { mySettlementCharge } from '@/lib/server/settlements';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settlements.pay');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function MyChargePage({
  params,
}: {
  readonly params: Promise<{ readonly chargeId: string }>;
}): Promise<React.JSX.Element> {
  const [{ chargeId }, t, locale] = await Promise.all([
    params,
    getTranslations('settlements'),
    getLocale(),
  ]);
  if (!IdSchema.safeParse(chargeId).success) notFound();
  const charge = await mySettlementCharge(chargeId);
  if (charge === null) notFound();

  const amount = formatMoney(charge.amount, charge.currency, locale);
  return (
    <div className="flex max-w-xl flex-col gap-6">
      <h1 className="type-h1">{charge.eventTitle ?? t('untitled')}</h1>
      <p className="type-body">
        {t('shareLine', { pct: charge.sharePct, amount })}
        {charge.decidedByRps ? ` · ${t('rps')}` : ''}
      </p>
      <p>
        <Badge>{t(`status.${charge.status}`)}</Badge>
      </p>
      {charge.payable ? (
        <PayShare
          mode="app"
          chargeId={charge.id}
          token={null}
          amount={charge.amount}
          currency={charge.currency}
          locale={locale}
          csrf={await csrfToken()}
          publishableKey={stripePublishableKey()}
        />
      ) : null}
      <Link
        href="/settlements"
        className="type-body-sm text-link underline-offset-2 hover:underline"
      >
        {t('back')}
      </Link>
    </div>
  );
}
