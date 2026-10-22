'use client';

/**
 * The queue, from the point of view of somebody standing in it (`RSVP-2`; P86c
 * · TASK-086c; feature map §14 row 2, Consumer column).
 *
 * Four states, and each of them is the server's:
 *
 * - **Not in it.** *Join the queue* — and the API answers `waitlist_not_full`
 *   while the event still has room, which is what "auto, capacity trigger"
 *   means (PRD §12 q642). That refusal is worded as an invitation to say Yes
 *   rather than as a failure, because it is not one.
 * - **Waiting.** The place in the line, and *Leave the queue*.
 * - **Offered.** *Claim your place*, with the countdown the offer runs on.
 *   Claiming is **answering Yes** — there is no claim route — so this control
 *   is `respondToEvent` with the party the entry already carries, and it
 *   cannot be refused for capacity: the place is held.
 * - **Offered, and the window has gone.** A sentence. The row still says
 *   `offered` because the job that resolves it is bookkeeping, so the panel
 *   asks the instant rather than the status (`eventWaitlistOfferIsLive`).
 *
 * Which of the four is `eventWaitlistAttendeeActions`, which reads the same
 * transition table the service asks under its row lock — never a list of
 * statuses written out here (the P81b rule).
 */

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import { eventWaitlistAttendeeActions, type EventWaitlistEntryView } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { joinEventWaitlist, leaveEventWaitlist } from '@/actions/attendance.actions';
import { respondToEvent } from '@/actions/event.actions';
import { Countdown } from '@/components/invitations/countdown';
import { EventFields } from '@/components/events/event-fields';
import {
  AnswersField,
  AnswersRefusedNote,
  refusedAnAnswer,
  useAnswerRefusal,
} from '@/components/events/registration-questions';
import { FormError } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { WAITLIST_REFUSALS } from '@/lib/attendance-view';
import { isKnownRefusal } from '@/lib/refusal-copy';

export function WaitlistPanel({
  csrf,
  eventId,
  entry,
  maxGuests,
  waitingCount,
  now,
  locale,
}: {
  readonly csrf: string;
  readonly eventId: string;
  /** This viewer's own entry, or `null` when they are not in the queue. */
  readonly entry: EventWaitlistEntryView | null;
  readonly maxGuests: number;
  readonly waitingCount: number;
  /**
   * The **server's** instant, rendered and passed down rather than taken from
   * the browser: a laptop with a wrong clock would tell somebody their claim
   * window had closed while the API was still holding the place (P81b).
   */
  readonly now: number;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('events.page.waitlist');
  const actions = entry === null ? null : eventWaitlistAttendeeActions(entry, new Date(now));

  if (entry === null || actions === null || !(actions.canLeave || actions.canClaim)) {
    return <JoinForm csrf={csrf} eventId={eventId} maxGuests={maxGuests} count={waitingCount} />;
  }

  return (
    <div className="flex flex-col gap-3" data-testid="waitlist-entry">
      {actions.canClaim ? (
        <>
          <p className="text-sm font-semibold" data-testid="waitlist-offered">
            {t('offered', { people: entry.guests + 1 })}
          </p>
          {entry.claimExpiresAt === null ? null : (
            <p className="text-sm">
              {t('claimWithin')}{' '}
              <Countdown
                expiresAt={entry.claimExpiresAt}
                now={now}
                locale={locale}
                testId="claim-countdown"
              />
            </p>
          )}
          <ClaimForm csrf={csrf} eventId={eventId} guests={entry.guests} />
        </>
      ) : actions.offerLapsed ? (
        <p className="text-sm" data-testid="waitlist-lapsed">
          {t('lapsed')}
        </p>
      ) : (
        <p className="text-sm" data-testid="waitlist-position">
          {entry.position === null ? t('waiting') : t('position', { n: entry.position })}
        </p>
      )}
      {actions.canLeave ? <LeaveForm csrf={csrf} eventId={eventId} /> : null}
    </div>
  );
}

function JoinForm({
  csrf,
  eventId,
  maxGuests,
  count,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly maxGuests: number;
  readonly count: number;
}): React.JSX.Element {
  const t = useTranslations('events.page.waitlist');
  const router = useRouter();
  const {
    result,
    pending,
    formProps: formActionForm,
  } = useKeptForm(joinEventWaitlist, { resetOnSuccess: true });

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  return (
    <form {...formActionForm} aria-label={t('heading')} className="flex flex-col gap-3">
      <EventFields csrf={csrf} eventId={eventId} />
      <p className="text-sm text-foreground-muted" data-testid="waitlist-count">
        {t('queueLength', { n: count })}
      </p>
      {maxGuests > 0 ? (
        <Input
          label={t('guests', { max: maxGuests })}
          name="guests"
          type="number"
          min={0}
          max={maxGuests}
          defaultValue={0}
          containerClassName="max-w-40"
        />
      ) : null}
      <Button type="submit" size="sm" loading={pending} data-testid="waitlist-join">
        {t('join')}
      </Button>
      <Refusal result={result} />
    </form>
  );
}

/** Claiming is answering Yes, with the party the entry already carries. */
function ClaimForm({
  csrf,
  eventId,
  guests,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly guests: number;
}): React.JSX.Element {
  const t = useTranslations('events.page.waitlist');
  const router = useRouter();
  const [result, formAction, pending] = useActionState(respondToEvent, undefined);
  // P100j: a claim is an RSVP, so it carries the registration answers too.
  useAnswerRefusal(result);

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  return (
    <form action={formAction}>
      <EventFields csrf={csrf} eventId={eventId} />
      <input type="hidden" name="guests" value={guests} />
      <AnswersField />
      <Button
        type="submit"
        name="response"
        value="going"
        size="sm"
        loading={pending}
        data-testid="waitlist-claim"
      >
        {t('claim')}
      </Button>
      <Refusal result={result} />
    </form>
  );
}

function LeaveForm({
  csrf,
  eventId,
}: {
  readonly csrf: string;
  readonly eventId: string;
}): React.JSX.Element {
  const t = useTranslations('events.page.waitlist');
  const router = useRouter();
  const [result, formAction, pending] = useActionState(leaveEventWaitlist, undefined);

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  return (
    <form action={formAction}>
      <EventFields csrf={csrf} eventId={eventId} />
      <Button
        type="submit"
        variant="ghost"
        size="sm"
        loading={pending}
        data-testid="waitlist-leave"
      >
        {t('leave')}
      </Button>
      <Refusal result={result} />
    </form>
  );
}

/**
 * The API's refusal, worded where this app has a word for it.
 *
 * Anything outside `WAITLIST_REFUSALS` keeps the API's own sentence — a
 * wording invented for a code this app does not know would be a guess about
 * what went wrong.
 */
function Refusal<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('events.page.waitlist');
  if (result === undefined || result.ok) return null;
  // P100j: an answer refused is said beside its question; say only where to look.
  if (refusedAnAnswer(result)) return <AnswersRefusedNote result={result} />;
  if (!isKnownRefusal(WAITLIST_REFUSALS, result.code)) return <FormError result={result} />;
  return (
    <p role="alert" className="text-sm text-danger" data-testid="waitlist-refusal">
      {t(`refused.${result.code ?? ''}`)}
    </p>
  );
}
