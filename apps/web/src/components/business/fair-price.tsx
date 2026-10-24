/**
 * Feature map §39 "fair-price estimate" — the typical price ranges a Certified
 * Partner program publishes, on the page of a listing certified in it
 * (TASK-106o · `MON-3`; ADR-162).
 *
 * This is where a visitor decides whether to ask for a quote, so it sits beside
 * the action row's Request Quote and links to the same page when that action
 * is drawn. Nothing here is a price the business must charge: the ranges are
 * the program's, for the listing's country and in its currency, and the copy
 * says so — a range read as a quote would be a promise nobody made.
 *
 * A server component. The ranges come from the public
 * `GET /certified-programs/:id/estimates` the page already read; a program
 * that is not open, or has no range for this country, is simply not passed in.
 */

import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { formatMoney } from '@jeiger/ui';
import type { FairPriceEstimates } from '@jeiger/contracts';
import { glassPanel } from '@/lib/glass';

export interface FairPriceProps {
  /** One block per program, each with at least one range. */
  readonly programs: readonly FairPriceEstimates[];
  /** The Request Quote page, when the action row draws that action. */
  readonly quoteHref?: string | undefined;
}

export async function FairPrice({
  programs,
  quoteHref,
}: FairPriceProps): Promise<React.JSX.Element | null> {
  if (programs.length === 0) return null;
  const [t, locale] = await Promise.all([getTranslations('business.fairPrice'), getLocale()]);

  return (
    <section
      id="fair-price"
      aria-labelledby="fair-price-heading"
      className={glassPanel('flex flex-col gap-3 p-5')}
    >
      <h2 id="fair-price-heading" className="type-h3">
        {t('heading')}
      </h2>
      <p className="text-sm text-foreground-muted">{t('explainer')}</p>

      {programs.map((program) => (
        <div key={program.programId} className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">{program.name}</h3>
          <dl className="flex flex-col gap-1 text-sm">
            {program.estimates.map((estimate) => (
              <div key={estimate.key} className="flex items-baseline justify-between gap-3">
                <dt className="text-foreground-muted">{estimate.label}</dt>
                <dd className="text-right tabular-nums">
                  {estimate.lowMinor === estimate.highMinor
                    ? formatMoney(estimate.lowMinor, estimate.currency, locale)
                    : t('range', {
                        low: formatMoney(estimate.lowMinor, estimate.currency, locale),
                        high: formatMoney(estimate.highMinor, estimate.currency, locale),
                      })}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}

      {quoteHref === undefined ? null : (
        <Link href={quoteHref} className="text-sm underline underline-offset-4">
          {t('requestQuote')}
        </Link>
      )}
    </section>
  );
}
