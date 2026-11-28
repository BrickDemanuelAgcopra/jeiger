'use client';

/**
 * What the courts or lanes cost for the event's slot — TASK-243p (`RST-6`,
 * `RST-7`, `MON-3`; PRD §12 q1465–q1469).
 *
 * The API prices the slot by the one contracts rule and sends the answer: the
 * amount, each run of minutes at one price (peak or off-peak) in the venue's
 * own time, and any demand multiplier. Nothing here computes a price. Until the
 * hold is made a demand-priced quote may change; once held it is locked.
 */

import { useLocale, useTranslations } from 'next-intl';
import { formatMoney } from '@jeiger/ui';
import type { VenueSlotQuote } from '@jeiger/contracts';

const MINUTE = 60_000;

export function VenueSlotPrice({
  price,
  timezone,
}: {
  readonly price: VenueSlotQuote;
  readonly timezone: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('events.venuePrice');
  const locale = useLocale();
  const money = (minor: number): string => formatMoney(minor, price.currency, locale);
  const clock = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    ...(timezone === undefined ? {} : { timeZone: timezone }),
  });
  const hours = (price.durationMin / 60).toLocaleString(locale, { maximumFractionDigits: 2 });
  const multiplier = (price.multiplierBp / 10_000).toLocaleString(locale, {
    maximumFractionDigits: 2,
  });

  return (
    <div className="flex flex-col gap-1 text-sm" data-testid="venue-slot-price">
      <p>
        {t(price.locked ? 'locked' : 'quote', {
          amount: money(price.amountMinor),
          units: price.units,
          hours,
        })}
      </p>
      {price.segments.length > 1 || price.multiplierBp !== 10_000 ? (
        <ul className="flex flex-col gap-1 text-foreground-muted">
          {price.segments.map((segment) => {
            const start = Date.parse(segment.startsAt);
            return (
              <li key={segment.startsAt}>
                {t('segment', {
                  from: clock.format(start),
                  to: clock.format(start + segment.minutes * MINUTE),
                  price: money(segment.priceMinor),
                })}
              </li>
            );
          })}
          {price.multiplierBp === 10_000 ? null : <li>{t('demand', { multiplier })}</li>}
        </ul>
      ) : null}
      {price.demand && !price.locked ? (
        <p className="text-xs text-foreground-muted">{t('mayChange')}</p>
      ) : null}
    </div>
  );
}
