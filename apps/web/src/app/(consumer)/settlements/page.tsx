/**
 * `/settlements` — what you owe, what you paid, and the money of the events you
 * organize (P77 · TASK-077b · `CS-8`, `PAY-3`; feature map §12 "Settlement:
 * Pay", §28 "Organizer Money page"; ADR-085).
 *
 * Signed-in only (the proxy's default). A share you still owe links to
 * `/settlements/:chargeId`, where you pay in the app — the page a push or an
 * inbox notice opens, since those never carry the pay link's token. An event
 * you organize links to its Money page.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';

import { mySettlements } from '@/lib/server/settlements';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settlements');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function SettlementsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [query, t, locale, mine] = await Promise.all([
    searchParams,
    getTranslations('settlements'),
    getLocale(),
    mySettlements(),
  ]);
  const paid = query['paid'] === '1';

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <h1 className="type-h1">{t('title')}</h1>
      {paid ? (
        <output className="block type-body-sm" data-testid="settlements-paid">
          {t('paidNotice')}
        </output>
      ) : null}

      <section aria-labelledby="my-shares" className="flex flex-col gap-3">
        <h2 id="my-shares" className="type-h3">
          {t('mine')}
        </h2>
        {mine === null || mine.charges.length === 0 ? (
          <p className={glassPanel('type-body-sm text-foreground-muted p-4')}>{t('mineEmpty')}</p>
        ) : (
          <ul className="flex flex-col gap-2" data-testid="my-shares">
            {mine.charges.map((charge) => (
              <li
                key={charge.id}
                className={glassPanel('flex flex-wrap items-center justify-between gap-2 p-3')}
              >
                <span className="flex flex-col">
                  <span className="font-medium">{charge.eventTitle ?? t('untitled')}</span>
                  <span className="type-body-sm text-foreground-muted">
                    {t('shareLine', {
                      pct: charge.sharePct,
                      amount: formatMoney(charge.amount, charge.currency, locale),
                    })}
                    {charge.decidedByRps ? ` · ${t('rps')}` : ''}
                  </span>
                </span>
                <span className="flex items-center gap-3">
                  <Badge>{t(`status.${charge.status}`)}</Badge>
                  {charge.payable ? (
                    <Link
                      href={`/settlements/${charge.id}` as Route}
                      className="text-link underline-offset-2 hover:underline"
                    >
                      {t('payNow')}
                    </Link>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="organized" className="flex flex-col gap-3">
        <h2 id="organized" className="type-h3">
          {t('organized')}
        </h2>
        {mine === null || mine.organized.length === 0 ? (
          <p className={glassPanel('type-body-sm text-foreground-muted p-4')}>
            {t('organizedEmpty')}
          </p>
        ) : (
          <ul className="flex flex-col gap-2" data-testid="organized-settlements">
            {mine.organized.map((settlement) => (
              <li
                key={settlement.id}
                className={glassPanel('flex flex-wrap items-center justify-between gap-2 p-3')}
              >
                <Link
                  href={`/events/${settlement.eventId}/money` as Route}
                  className="font-medium text-link underline-offset-2 hover:underline"
                >
                  {settlement.eventTitle ?? t('untitled')}
                </Link>
                <span className="type-body-sm text-foreground-muted">
                  {t('collectedLine', {
                    collected: formatMoney(settlement.collectedAmount, settlement.currency, locale),
                    total: formatMoney(settlement.totalAmount, settlement.currency, locale),
                  })}
                </span>
                <Badge>{t(`settlementStatus.${settlement.status}`)}</Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
