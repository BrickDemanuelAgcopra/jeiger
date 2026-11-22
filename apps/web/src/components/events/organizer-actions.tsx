'use client';

/**
 * What only the people running an event can press (P52, feature map §11
 * "draft, copy", "Create/edit/cancel/delete"; PDD §8.1 "submit", "delete").
 *
 * - **Send invitations** — publish if still a draft, then Draft → Sent. The
 *   checklist is `sendReadiness()`, the same conditions the API refuses on,
 *   so the button says *why* it is not ready instead of failing on press.
 * - **Copy** — a new draft of the same kind, opened in the form.
 * - **Publish** — a draft of a kind with no cost share (P86c). The kinds that
 *   have one publish as the first half of *Send invitations*, because for them
 *   being visible and asking people to answer are one act; a `standard` or
 *   `community` event has nobody to invite and had **no way to be published at
 *   all** until this task, which made RSVPs, the queue, the door and tickets
 *   unreachable from any browser.
 * - **Delete draft** — a draft only; a published event is cancelled instead,
 *   with the reason the people coming will read. A refused cancel keeps the
 *   reason as typed ({@link useKeptForm}, TASK-130b).
 *
 * A `can()` refusal — the month's `events.per_month` spent at *Send* or
 * *Publish* — is worded by {@link EventFormError}, with when it comes back.
 */

import { useActionState, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import {
  isCostShareEventType,
  isOfficialEventType,
  type EventStatus,
  type EventType,
} from '@jeiger/contracts';

import {
  cancelEvent,
  copyEvent,
  deleteDraft,
  publishEvent,
  sendInvitations,
} from '@/actions/event.actions';
import { EventFields } from '@/components/events/event-fields';
import { EventFormError } from '@/components/events/event-form-error';
import { PayoutsForm } from '@/components/events/fundraising-money';
import { errorFor, FormError } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import type { ReadinessItem } from '@/lib/event-form';

export function SendPanel({
  csrf,
  eventId,
  eventType,
  missing,
  idempotencyKey,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly eventType: 'meetup' | 'date';
  readonly missing: readonly ReadinessItem[];
  readonly idempotencyKey: string;
}): React.JSX.Element {
  const t = useTranslations('events.send');
  // Success is a redirect to the event page, made by the action itself.
  const [result, formAction, pending] = useActionState(sendInvitations, undefined);
  // TASK-222 (q1342): a venueless Meetup pays its organizer, who sets payouts up here.
  const needsPayout =
    result !== undefined &&
    !result.ok &&
    result.fieldErrors.some((error) => error.code === 'payout_account_required');

  return (
    <div className="flex flex-col gap-3">
      <form action={formAction} aria-label={t('heading')} className="flex flex-col gap-3">
        <EventFields csrf={csrf} eventId={eventId} />
        <input type="hidden" name="eventType" value={eventType} />
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        {missing.length === 0 ? (
          <p className="text-sm">{t('ready')}</p>
        ) : (
          <div className="flex flex-col gap-1">
            <p className="text-sm">{t('notReady')}</p>
            <ul className="list-disc pl-5 text-sm text-foreground-muted" data-testid="send-missing">
              {missing.map((item) => (
                <li key={item}>{t(`missing.${item}`)}</li>
              ))}
            </ul>
          </div>
        )}
        <EventFormError result={result} />
        {/* TASK-240: too few Theme products — the API's sentence above, the way there here. */}
        {result !== undefined && !result.ok && result.code === 'themes_required' ? (
          <a href="#theme" className="self-start text-sm font-medium underline underline-offset-4">
            {t('toTheme')}
          </a>
        ) : null}
        {result !== undefined && !result.ok && result.fieldErrors.length > 0 ? (
          <ul role="alert" className="flex flex-col gap-1 text-sm text-danger">
            {result.fieldErrors.map((error) => (
              <li key={`${error.path}:${error.code}`}>{error.message}</li>
            ))}
          </ul>
        ) : null}
        <Button
          type="submit"
          loading={pending}
          disabled={missing.length > 0}
          className="self-start"
        >
          {t('send')}
        </Button>
      </form>
      {needsPayout ? <PayoutsForm csrf={csrf} needed={t('payoutNeeded')} /> : null}
    </div>
  );
}

export function OrganizerActions({
  csrf,
  eventId,
  type,
  status,
  publishDirectly,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly type: EventType;
  readonly status: EventStatus;
  /**
   * TASK-173 · `RSVP-6`: a Meetup taking RSVPs may go live on its share link
   * alone, so it is offered Publish as well as Send.
   */
  readonly publishDirectly?: boolean;
}): React.JSX.Element {
  const t = useTranslations('events.organizer');
  const router = useRouter();
  const [copied, copyAction, copying] = useActionState(copyEvent, undefined);
  const [deleted, deleteAction, deleting] = useActionState(deleteDraft, undefined);
  const {
    result: cancelled,
    pending: cancelling,
    formProps: cancelForm,
  } = useKeptForm(cancelEvent);
  const [published, publishAction, publishing] = useActionState(publishEvent, undefined);
  const official = isOfficialEventType(type);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showCancel, setShowCancel] = useState(false);

  // Copy and delete answer with a redirect from the action; only cancel stays here.
  useEffect(() => {
    if (cancelled?.ok === true) router.refresh();
  }, [cancelled, router]);
  // Closed by the answer itself: a cancelled event offers no cancel form.
  const cancelOpen = showCancel && cancelled?.ok !== true;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {/*
         * A cost-share kind publishes through *Send invitations* — the two are
         * one act there — so offering a second button would be two ways to do
         * the same thing, one of which leaves the event visible with nobody
         * invited.
         */}
        {/*
         * P88f · an official event is published only from the staff console,
         * and copied not at all: `EventService` refuses the kind through every
         * consumer door (P88c), so both buttons would be refusals waiting to
         * happen. Editing, cancelling and deleting a draft stay — any
         * Community Manager may do those here as an editor.
         */}
        {official ? (
          <p className="text-sm text-foreground-muted" data-testid="official-event-note">
            {t('officialNote')}
          </p>
        ) : null}
        {status === 'draft' &&
        (!isCostShareEventType(type) || publishDirectly === true) &&
        !official ? (
          <form action={publishAction}>
            <EventFields csrf={csrf} eventId={eventId} />
            <Button type="submit" size="sm" loading={publishing} data-testid="publish-event">
              {t('publish')}
            </Button>
          </form>
        ) : null}

        {official ? null : (
          <form action={copyAction}>
            <EventFields csrf={csrf} eventId={eventId} />
            <input type="hidden" name="type" value={type} />
            <Button type="submit" variant="secondary" size="sm" loading={copying}>
              {t('copy')}
            </Button>
          </form>
        )}

        {status === 'draft' ? (
          confirmDelete ? (
            <form action={deleteAction} className="flex items-center gap-2">
              <EventFields csrf={csrf} eventId={eventId} />
              <span className="text-sm">{t('deleteConfirm')}</span>
              <Button type="submit" variant="danger" size="sm" loading={deleting}>
                {t('deleteYes')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setConfirmDelete(false)}
              >
                {t('keep')}
              </Button>
            </form>
          ) : (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setConfirmDelete(true)}
            >
              {t('delete')}
            </Button>
          )
        ) : null}

        {status === 'published' && !cancelOpen ? (
          <Button type="button" variant="secondary" size="sm" onClick={() => setShowCancel(true)}>
            {t('cancel')}
          </Button>
        ) : null}
      </div>

      <EventFormError result={published} />

      {cancelOpen ? (
        <form {...cancelForm} className="flex max-w-md flex-col gap-2">
          <EventFields csrf={csrf} eventId={eventId} />
          <Input
            label={t('cancelReason')}
            name="reason"
            required
            maxLength={2_000}
            error={errorFor(cancelled, 'reason')}
          />
          <div className="flex gap-2">
            <Button type="submit" variant="danger" size="sm" loading={cancelling}>
              {t('cancelYes')}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setShowCancel(false)}>
              {t('keep')}
            </Button>
          </div>
        </form>
      ) : null}

      <EventFormError result={copied} />
      <FormError result={deleted} />
      <FormError result={cancelled} />
    </div>
  );
}
