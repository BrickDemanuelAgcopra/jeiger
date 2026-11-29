'use client';

/**
 * Extend the session — TASK-243r (`RST-6`; the organizer's half of TASK-243o,
 * PRD §12 q1430, q1431).
 *
 * The extensions the event's venue booking already has (how many minutes, who
 * pressed it, the new end, and what the extra time added to the court payment
 * or left owed) and — while the booking is accepted and has not ended — a form
 * to extend it by a number of minutes. The API decides whether the same lanes
 * or courts are free for the extra time, turnaround included; a refusal is
 * worded here by its `reason` (`refusal.*`), never by the API's English. The
 * business dashboard's panel says the same from the venue's side.
 *
 * Nothing renders when the booking cannot be extended and never was.
 */

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Button, Input, formatMoney } from '@jeiger/ui';
import {
  VENUE_EXTENSION_MINUTES_MAX,
  VENUE_EXTENSION_MINUTES_MIN,
  VENUE_EXTENSION_MINUTES_STEP,
  VENUE_EXTENSION_REFUSALS,
  type VenueBookingExtension,
  type VenueExtensionRefusal,
} from '@jeiger/contracts';

import { extendEventVenueSession } from '@/actions/event.actions';
import type { ActionResult } from '@/actions/action-result';
import { EventFields } from '@/components/events/event-fields';
import { EventFormError } from '@/components/events/event-form-error';
import { useKeptForm } from '@/components/forms/kept-form';

export interface VenueExtensionsCardProps {
  readonly csrf: string;
  readonly eventId: string;
  readonly extensions: readonly VenueBookingExtension[];
  /** The booking is accepted and has not ended, by the server's clock. */
  readonly open: boolean;
  /** The event's zone, for the new end times. */
  readonly timezone: string;
}

const REFUSALS: ReadonlySet<string> = new Set(VENUE_EXTENSION_REFUSALS);

/** The refusal an action came back with (`code: extension:<reason>`), or null. */
export function extensionRefusalOf(
  result: ActionResult<null> | undefined,
): VenueExtensionRefusal | null {
  if (result === undefined || result.ok || result.code?.startsWith('extension:') !== true) {
    return null;
  }
  const reason = result.code.slice('extension:'.length);
  return REFUSALS.has(reason) ? (reason as VenueExtensionRefusal) : null;
}

export function VenueExtensionsCard(props: VenueExtensionsCardProps): React.JSX.Element | null {
  const { csrf, eventId, extensions, open, timezone } = props;
  const t = useTranslations('events.venueExtensions');
  const locale = useLocale();
  const router = useRouter();
  const extend = useKeptForm(extendEventVenueSession);

  useEffect(() => {
    if (extend.result?.ok === true) router.refresh();
  }, [extend.result, router]);

  if (!open && extensions.length === 0) return null;

  const clock = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: timezone,
    }).format(new Date(iso));
  const result = extend.result;
  const refusal = extensionRefusalOf(result);
  const minutesError =
    result === undefined || result.ok
      ? undefined
      : result.fieldErrors.find((error) => error.path === 'minutes') === undefined
        ? undefined
        : t('minutesError', {
            min: VENUE_EXTENSION_MINUTES_MIN,
            max: VENUE_EXTENSION_MINUTES_MAX,
            step: VENUE_EXTENSION_MINUTES_STEP,
          });

  return (
    <section
      aria-labelledby={`${eventId}-venue-extensions`}
      className="flex flex-col gap-3 border-t border-border pt-4"
      data-testid="venue-extensions"
    >
      <h3 id={`${eventId}-venue-extensions`} className="type-label">
        {t('heading')}
      </h3>
      <p className="text-xs text-foreground-muted">{t('explainer')}</p>

      {extensions.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('none')}</p>
      ) : (
        <ul className="flex flex-col gap-2 text-sm" data-testid="venue-extensions-list">
          {extensions.map((extension) => (
            <li key={extension.id}>
              <span className="font-medium">
                {t('line', {
                  minutes: extension.minutes,
                  by: t(`by.${extension.by}`),
                  end: clock(extension.newEnd),
                })}
              </span>
              {extension.amountMinor === null || extension.currency === null ? null : (
                <span className="block text-xs text-foreground-muted">
                  {t(`payment.${extension.payment}`, {
                    amount: formatMoney(extension.amountMinor, extension.currency, locale),
                  })}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {open ? (
        <form
          action={extend.formProps.action}
          onSubmit={extend.formProps.onSubmit}
          className="flex flex-col gap-3"
          data-testid="venue-extension-form"
        >
          <EventFields csrf={csrf} eventId={eventId} />
          <Input
            name="minutes"
            type="number"
            label={t('minutes')}
            hint={t('minutesHint', {
              min: VENUE_EXTENSION_MINUTES_MIN,
              max: VENUE_EXTENSION_MINUTES_MAX,
              step: VENUE_EXTENSION_MINUTES_STEP,
            })}
            min={VENUE_EXTENSION_MINUTES_MIN}
            max={VENUE_EXTENSION_MINUTES_MAX}
            step={VENUE_EXTENSION_MINUTES_STEP}
            defaultValue={30}
            error={minutesError}
            required
          />
          {refusal === null ? (
            minutesError === undefined ? (
              <EventFormError result={result} />
            ) : null
          ) : (
            <p className="text-sm text-danger" role="alert" data-testid="venue-extension-refusal">
              {t(`refusal.${refusal}`)}
            </p>
          )}
          {result?.ok === true ? (
            <output className="block text-sm text-success">{t('extended')}</output>
          ) : null}
          <div>
            <Button type="submit" loading={extend.pending}>
              {t('extend')}
            </Button>
          </div>
        </form>
      ) : (
        <p className="text-sm text-foreground-muted">{t('closed')}</p>
      )}
    </section>
  );
}
