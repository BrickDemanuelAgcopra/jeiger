/**
 * The rain checks the organizer holds at this event's venue — TASK-243f
 * (`RST-7`; ADR-181 §5).
 *
 * What the venue gave for a closure, an interrupted round or lane time lost to
 * a fault: worth money, places or minutes, what is left and until when. The
 * venue's staff redeem one on a later booking here; it is never a cash refund,
 * so nothing on this card pays one out. Shown only when there is one.
 */

import { useLocale, useTranslations } from 'next-intl';
import { formatMoney } from '@jeiger/ui';
import type { VenueRainCheck } from '@jeiger/contracts';

export function VenueRainChecksCard({
  eventId,
  checks,
  timezone,
}: {
  readonly eventId: string;
  readonly checks: readonly VenueRainCheck[];
  /** The event's zone, for the dates. */
  readonly timezone: string;
}): React.JSX.Element {
  const t = useTranslations('events.venueRainChecks');
  const locale = useLocale();
  const worth = (check: VenueRainCheck, amount: number): string =>
    check.unit === 'value' && check.currency !== null
      ? formatMoney(amount, check.currency, locale)
      : t(`unitAmount.${check.unit}`, { amount });
  const day = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      timeZone: timezone,
    }).format(new Date(iso));

  return (
    <section
      aria-labelledby={`${eventId}-venue-rain-checks`}
      className="flex flex-col gap-3 border-t border-border pt-4"
      data-testid="venue-rain-checks"
    >
      <h3 id={`${eventId}-venue-rain-checks`} className="type-label">
        {t('heading')}
      </h3>
      <p className="text-xs text-foreground-muted">{t('explainer')}</p>
      <ul className="flex flex-col gap-2 text-sm">
        {checks.map((check) => (
          <li key={check.id}>
            {t('line', {
              kind: t(`kind.${check.kind}`),
              status: t(`status.${check.status}`),
              remaining: worth(check, check.remaining),
              amount: worth(check, check.amount),
              date: day(check.expiresAt),
            })}
            {check.restrictions === null ? null : (
              <span className="block text-xs text-foreground-muted">{check.restrictions}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
