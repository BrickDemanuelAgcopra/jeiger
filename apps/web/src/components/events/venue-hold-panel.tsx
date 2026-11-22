'use client';

/**
 * Instant booking on the Create Event form — TASK-241c (`EVT-22`, PRD §12
 * q1348, ADR-180 §3–4).
 *
 * Where the venue offers the event's venue type for instant booking, the
 * organizer can hold its free courts for the event's slot (`venue.hold_minutes`)
 * and Send confirms them with no answer from the venue. Where it cannot — the
 * notice is too short, the venue does not offer it, the courts are taken — the
 * panel says why, and the venue is asked as before when the event is sent.
 *
 * The countdown paints first from the server's `now` (identical hydration) and
 * is not a live region; a lapsed hold reads as none on the next load.
 */

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Checkbox } from '@jeiger/ui';
import type { VenueHoldOptions, VenueHoldRefusal } from '@jeiger/contracts';

import { holdEventVenue, releaseEventVenueHold } from '@/actions/event.actions';
import { EventFields } from '@/components/events/event-fields';
import { EventFormError } from '@/components/events/event-form-error';
import { useKeptForm } from '@/components/forms/kept-form';

export interface VenueHoldPanelProps {
  readonly csrf: string;
  readonly eventId: string;
  readonly options: VenueHoldOptions;
  /** The server's clock when the page was drawn. */
  readonly now: string;
  readonly locked: boolean;
}

/** Whole minutes and seconds left, never negative. */
export function remainingOf(expiresAt: string, now: number): { minutes: number; seconds: number } {
  const left = Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000));
  return { minutes: Math.floor(left / 60), seconds: left % 60 };
}

export function VenueHoldPanel(props: VenueHoldPanelProps): React.JSX.Element | null {
  const { csrf, eventId, options, now, locked } = props;
  const t = useTranslations('events.venueHold');
  const router = useRouter();
  const hold = useKeptForm(holdEventVenue);
  const release = useKeptForm(releaseEventVenueHold);
  const [clock, setClock] = useState(() => Date.parse(now));

  useEffect(() => {
    if (hold.result?.ok === true || release.result?.ok === true) router.refresh();
  }, [hold.result, release.result, router]);

  useEffect(() => {
    if (options.hold === null) return undefined;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [options.hold]);

  if (options.refusal === 'off' || options.refusal === 'no_venue') return null;

  const refusedBy = refusalCode(hold.result);
  const reason: VenueHoldRefusal | null = refusedBy ?? (options.available ? null : options.refusal);
  const live = options.hold !== null && Date.parse(options.hold.expiresAt) > clock;
  const labelOf = new Map(options.freeUnits.map((unit) => [unit.id, unit.label]));

  return (
    <section
      aria-labelledby={`${eventId}-venue-hold`}
      className="flex flex-col gap-3 border-t border-border pt-4"
      data-testid="venue-hold"
    >
      <h3 id={`${eventId}-venue-hold`} className="type-label">
        {t('heading')}
      </h3>

      {live && options.hold !== null ? (
        <form
          action={release.formProps.action}
          onSubmit={release.formProps.onSubmit}
          className="flex flex-col gap-2"
        >
          <EventFields csrf={csrf} eventId={eventId} />
          <p className="text-sm" data-testid="venue-hold-held">
            {t('held', {
              units: options.hold.unitIds.map((id) => labelOf.get(id) ?? t('aUnit')).join(', '),
              minutes: remainingOf(options.hold.expiresAt, clock).minutes,
              seconds: String(remainingOf(options.hold.expiresAt, clock).seconds).padStart(2, '0'),
            })}
          </p>
          <p className="text-sm text-foreground-muted">{t('heldHint')}</p>
          <EventFormError result={release.result} />
          {locked ? null : (
            <Button type="submit" variant="ghost" loading={release.pending} className="self-start">
              {t('release')}
            </Button>
          )}
        </form>
      ) : reason !== null ? (
        <p className="text-sm text-foreground-muted" data-testid="venue-hold-refusal">
          {t(`refusals.${reason}`)}
        </p>
      ) : (
        <form
          action={hold.formProps.action}
          onSubmit={hold.formProps.onSubmit}
          className="flex flex-col gap-3"
        >
          <EventFields csrf={csrf} eventId={eventId} />
          <p className="text-sm text-foreground-muted">
            {t('available', { count: options.unitsRequested, minutes: options.holdMinutes })}
          </p>
          <fieldset className="flex flex-wrap gap-3" disabled={locked}>
            <legend className="sr-only">{t('choose', { count: options.unitsRequested })}</legend>
            {options.freeUnits.map((unit) => (
              <Checkbox key={unit.id} name="unitId" value={unit.id} label={unit.label} />
            ))}
          </fieldset>
          <p className="text-xs text-foreground-muted">{t('chooseHint')}</p>
          <EventFormError result={hold.result} />
          {locked ? null : (
            <Button type="submit" loading={hold.pending} className="self-start">
              {t('hold', { count: options.unitsRequested })}
            </Button>
          )}
        </form>
      )}
    </section>
  );
}

/** The refusal a hold came back with (`code: hold:<reason>`), or null. */
function refusalCode(
  result: { readonly ok: boolean; readonly code?: string | undefined } | undefined,
): VenueHoldRefusal | null {
  if (result === undefined || result.ok || result.code?.startsWith('hold:') !== true) return null;
  return result.code.slice('hold:'.length) as VenueHoldRefusal;
}
