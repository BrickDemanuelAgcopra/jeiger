'use client';

/**
 * What only the people running an event can press (P52, feature map §11
 * "draft, copy", "Create/edit/cancel/delete"; PDD §8.1 "submit", "delete").
 *
 * - **Send invitations** — publish if still a draft, then Draft → Sent. The
 *   checklist is `sendReadiness()`, the same conditions the API refuses on,
 *   so the button says *why* it is not ready instead of failing on press.
 * - **Copy** — a new draft of the same kind, opened in the form.
 * - **Delete draft** — a draft only; a published event is cancelled instead,
 *   with the reason the people coming will read.
 */

import { useActionState, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import type { EventStatus, EventType } from '@jeiger/contracts';

import { cancelEvent, copyEvent, deleteDraft, sendInvitations } from '@/actions/event.actions';
import { EventFields } from '@/components/events/event-fields';
import { errorFor, FormError } from '@/components/forms/form-parts';
import { eventEditHref, eventHref, type ReadinessItem } from '@/lib/event-form';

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
  const router = useRouter();
  const [result, formAction, pending] = useActionState(sendInvitations, undefined);

  useEffect(() => {
    if (result?.ok === true) router.push(eventHref(eventId));
  }, [result, router, eventId]);

  return (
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
      <FormError result={result} />
      {result !== undefined && !result.ok && result.fieldErrors.length > 0 ? (
        <ul role="alert" className="flex flex-col gap-1 text-sm text-danger">
          {result.fieldErrors.map((error) => (
            <li key={`${error.path}:${error.code}`}>{error.message}</li>
          ))}
        </ul>
      ) : null}
      <Button type="submit" loading={pending} disabled={missing.length > 0} className="self-start">
        {t('send')}
      </Button>
    </form>
  );
}

export function OrganizerActions({
  csrf,
  eventId,
  type,
  status,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly type: EventType;
  readonly status: EventStatus;
}): React.JSX.Element {
  const t = useTranslations('events.organizer');
  const router = useRouter();
  const [copied, copyAction, copying] = useActionState(copyEvent, undefined);
  const [deleted, deleteAction, deleting] = useActionState(deleteDraft, undefined);
  const [cancelled, cancelAction, cancelling] = useActionState(cancelEvent, undefined);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showCancel, setShowCancel] = useState(false);

  useEffect(() => {
    if (copied?.ok === true) router.push(eventEditHref(copied.data.id));
  }, [copied, router]);
  useEffect(() => {
    if (deleted?.ok === true) router.push('/events');
  }, [deleted, router]);
  useEffect(() => {
    if (cancelled?.ok === true) router.refresh();
  }, [cancelled, router]);
  // Closed by the answer itself: a cancelled event offers no cancel form.
  const cancelOpen = showCancel && cancelled?.ok !== true;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <form action={copyAction}>
          <EventFields csrf={csrf} eventId={eventId} />
          <input type="hidden" name="type" value={type} />
          <Button type="submit" variant="secondary" size="sm" loading={copying}>
            {t('copy')}
          </Button>
        </form>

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

      {cancelOpen ? (
        <form action={cancelAction} className="flex max-w-md flex-col gap-2">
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

      <FormError result={copied} />
      <FormError result={deleted} />
      <FormError result={cancelled} />
    </div>
  );
}
