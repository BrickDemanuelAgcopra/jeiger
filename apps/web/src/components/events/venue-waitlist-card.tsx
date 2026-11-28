'use client';

/**
 * The lane waitlist on the event page — TASK-243n (`RST-6`; PRD §12 q1460–q1464).
 *
 * When no lanes are free for the event's slot (the hold panel says the lanes
 * are taken), the organizer may wait for one: Join puts the event in the
 * venue's line, and its place is shown. When lanes free they are held for the
 * head of the line for the claim window: Claim keeps them (they become the
 * event's hold, which Send confirms as any hold), Let them go passes them on.
 * An unclaimed offer lapses and goes to the next in line, which the card says.
 *
 * Nothing renders when the event cannot wait and has never waited.
 */

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import {
  VENUE_WAITLIST_CLAIM_REFUSALS,
  VENUE_WAITLIST_JOIN_REFUSALS,
  type VenueWaitlistClaimRefusal,
  type VenueWaitlistJoinRefusal,
  type VenueWaitlistView,
} from '@jeiger/contracts';

import { changeVenueWaitlist } from '@/actions/event.actions';
import type { ActionResult } from '@/actions/action-result';
import { EventFields } from '@/components/events/event-fields';
import { EventFormError } from '@/components/events/event-form-error';
import { useKeptForm } from '@/components/forms/kept-form';

export interface VenueWaitlistCardProps {
  readonly csrf: string;
  readonly eventId: string;
  readonly view: VenueWaitlistView;
  /** The event's zone, for the slot and the offer's deadline. */
  readonly timezone: string;
  readonly locked: boolean;
}

type Refusal = VenueWaitlistJoinRefusal | VenueWaitlistClaimRefusal;
const REFUSALS: ReadonlySet<string> = new Set([
  ...VENUE_WAITLIST_JOIN_REFUSALS,
  ...VENUE_WAITLIST_CLAIM_REFUSALS,
]);

/** The refusal an action came back with (`code: waitlist:<reason>`), or null. */
export function waitlistRefusalOf(result: ActionResult<null> | undefined): Refusal | null {
  if (result === undefined || result.ok || result.code?.startsWith('waitlist:') !== true) {
    return null;
  }
  const reason = result.code.slice('waitlist:'.length);
  return REFUSALS.has(reason) ? (reason as Refusal) : null;
}

/** Does the card have anything to say? */
export function waitlistCardShown(view: VenueWaitlistView): boolean {
  const status = view.entry?.status;
  return (
    view.joinable ||
    status === 'waiting' ||
    status === 'offered' ||
    status === 'lapsed' ||
    status === 'claimed'
  );
}

export function VenueWaitlistCard(props: VenueWaitlistCardProps): React.JSX.Element | null {
  const { csrf, eventId, view, timezone, locked } = props;
  const t = useTranslations('events.venueWaitlist');
  const locale = useLocale();
  const router = useRouter();
  const change = useKeptForm(changeVenueWaitlist);

  useEffect(() => {
    if (change.result?.ok === true) router.refresh();
  }, [change.result, router]);

  if (!waitlistCardShown(view)) return null;

  const when = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: timezone,
    }).format(new Date(iso));
  const clock = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: timezone,
    }).format(new Date(iso));
  const refusal = waitlistRefusalOf(change.result);
  const entry = view.entry;
  const status = entry?.status;

  /** One button that sends one move. */
  const move = (name: 'join' | 'leave' | 'claim', label: string, primary: boolean) =>
    locked ? null : (
      <form action={change.formProps.action} onSubmit={change.formProps.onSubmit}>
        <EventFields csrf={csrf} eventId={eventId} />
        <input type="hidden" name="move" value={name} />
        <Button type="submit" variant={primary ? 'primary' : 'ghost'} loading={change.pending}>
          {label}
        </Button>
      </form>
    );

  return (
    <section
      aria-labelledby={`${eventId}-venue-waitlist`}
      className="flex flex-col gap-3 border-t border-border pt-4"
      data-testid="venue-waitlist"
      data-status={status ?? 'none'}
    >
      <h3 id={`${eventId}-venue-waitlist`} className="type-label">
        {t('heading')}
      </h3>

      {status === 'waiting' && entry !== null ? (
        <p className="text-sm" data-testid="venue-waitlist-waiting">
          {t('waiting', {
            position: entry.position ?? 1,
            slot: when(entry.slotStart),
            minutes: view.claimMinutes,
          })}
        </p>
      ) : status === 'offered' && entry !== null && entry.offerExpiresAt !== null ? (
        <p className="text-sm font-medium" data-testid="venue-waitlist-offered">
          {t('offered', { until: clock(entry.offerExpiresAt), slot: when(entry.slotStart) })}
        </p>
      ) : status === 'claimed' ? (
        <p className="text-sm" data-testid="venue-waitlist-claimed">
          {t('claimed')}
        </p>
      ) : status === 'lapsed' ? (
        <p className="text-sm text-foreground-muted" data-testid="venue-waitlist-lapsed">
          {t('lapsed')}
        </p>
      ) : null}

      {view.joinable && status !== 'waiting' && status !== 'offered' ? (
        <p className="text-sm text-foreground-muted">
          {t('offer', { minutes: view.claimMinutes })}
        </p>
      ) : null}

      {refusal === null ? (
        <EventFormError result={change.result} />
      ) : (
        <p className="text-sm text-danger" role="alert" data-testid="venue-waitlist-refusal">
          {t(`refusal.${refusal}`)}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {status === 'offered' ? move('claim', t('claim'), true) : null}
        {status === 'offered' ? move('leave', t('letGo'), false) : null}
        {status === 'waiting' ? move('leave', t('leave'), false) : null}
        {view.joinable && status !== 'waiting' && status !== 'offered'
          ? move('join', t('join'), true)
          : null}
      </div>
    </section>
  );
}
