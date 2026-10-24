'use client';

/**
 * The event page's writes for somebody taking part (P52 · `EVT-9`, feature map
 * §11 "Save event", "Event photos, reviews, comments, chat"; §14 RSVP).
 *
 * Each is a small form over its own Server Action. None pre-checks a rule the
 * API decides — who may RSVP, comment, chat or add a photo is `EventAccess`
 * and `EventAttendees` on every call — so a refusal is shown, not predicted.
 */

import { useActionState, useEffect, useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import type { RsvpStatus } from '@jeiger/contracts';

import {
  joinEventChat,
  postEventComment,
  respondToEvent,
  setEventSaved,
} from '@/actions/event.actions';
import { EventFields, TEXTAREA_CLASS } from '@/components/events/event-fields';
import {
  AnswersField,
  AnswersRefusedNote,
  refusedAnAnswer,
  useAnswerRefusal,
} from '@/components/events/registration-questions';
import { FormError } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { readCsrfCookie } from '@/lib/client/csrf-client';
import { CSRF_HEADER } from '@/lib/csrf-field';

interface EventRef {
  readonly csrf: string;
  readonly eventId: string;
}

/** Going / Maybe / Not going, with guests up to the event's own maximum. */
export function RsvpPanel({
  csrf,
  eventId,
  current,
  maxGuests,
}: EventRef & {
  readonly current: RsvpStatus | null;
  readonly maxGuests: number;
}): React.JSX.Element {
  const t = useTranslations('events.page.rsvp');
  const router = useRouter();
  const {
    result,
    pending,
    formProps: formActionForm,
  } = useKeptForm(respondToEvent, { resetOnSuccess: true });
  useAnswerRefusal(result);

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  return (
    <form {...formActionForm} aria-label={t('heading')} className="flex flex-col gap-3">
      <EventFields csrf={csrf} eventId={eventId} />
      {/* P100j: the registration answers, drawn above both this and the waitlist's claim. */}
      <AnswersField />
      {current === null ? null : (
        <p className="text-sm" data-testid="rsvp-status">
          {t('youAre', { status: t(`status.${current}`) })}
        </p>
      )}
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
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="response" value="going" loading={pending} size="sm">
          {t('going')}
        </Button>
        <Button type="submit" name="response" value="maybe" variant="secondary" size="sm">
          {t('maybe')}
        </Button>
        {current === null || current === 'not_going' ? null : (
          <Button type="submit" name="response" value="not_going" variant="ghost" size="sm">
            {t('notGoing')}
          </Button>
        )}
      </div>
      {refusedAnAnswer(result) ? (
        <AnswersRefusedNote result={result} />
      ) : (
        <FormError result={result} />
      )}
    </form>
  );
}

/** Save or unsave. */
export function SaveButton({
  csrf,
  eventId,
  saved,
}: EventRef & { readonly saved: boolean }): React.JSX.Element {
  const t = useTranslations('events.page');
  const router = useRouter();
  const [result, formAction, pending] = useActionState(setEventSaved, undefined);

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  return (
    <form action={formAction}>
      <EventFields csrf={csrf} eventId={eventId} />
      <input type="hidden" name="saved" value={saved ? 'false' : 'true'} />
      <Button type="submit" variant="secondary" size="sm" loading={pending} aria-pressed={saved}>
        {saved ? t('saved') : t('save')}
      </Button>
      <FormError result={result} />
    </form>
  );
}

/** Join the event chat, then open it in Messages. */
export function ChatButton({ csrf, eventId }: EventRef): React.JSX.Element {
  const t = useTranslations('events.page');
  const router = useRouter();
  const [result, formAction, pending] = useActionState(joinEventChat, undefined);

  useEffect(() => {
    if (result?.ok === true)
      router.push(`/messages/${encodeURIComponent(result.data.conversationId)}`);
  }, [result, router]);

  return (
    <form action={formAction}>
      <EventFields csrf={csrf} eventId={eventId} />
      <Button type="submit" variant="secondary" size="sm" loading={pending}>
        {t('chat')}
      </Button>
      <FormError result={result} />
    </form>
  );
}

/** A comment, or a reply under `parentId`. */
export function CommentForm({
  csrf,
  eventId,
  parentId,
}: EventRef & { readonly parentId?: string }): React.JSX.Element {
  const t = useTranslations('events.page.comments');
  const router = useRouter();
  const bodyId = useId();
  const {
    result,
    pending,
    formProps: formActionForm,
  } = useKeptForm(postEventComment, { resetOnSuccess: true });

  // The textarea is uncontrolled: a refusal keeps it, a success empties it (TASK-130a).
  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  return (
    <form {...formActionForm} className="flex max-w-2xl flex-col gap-2">
      <EventFields csrf={csrf} eventId={eventId} />
      {parentId === undefined ? null : <input type="hidden" name="parentId" value={parentId} />}
      <label htmlFor={bodyId} className="text-sm font-medium">
        {parentId === undefined ? t('composer') : t('replyLabel')}
      </label>
      <textarea
        id={bodyId}
        name="body"
        required
        rows={parentId === undefined ? 3 : 2}
        maxLength={10_000}
        className={TEXTAREA_CLASS}
      />
      <FormError result={result} />
      <Button type="submit" size="sm" loading={pending} className="self-start">
        {parentId === undefined ? t('post') : t('reply')}
      </Button>
    </form>
  );
}

/** Add a photo to the event's album (`EVT-9`). Moderation decides when it shows. */
export function PhotoUpload({ eventId }: { readonly eventId: string }): React.JSX.Element {
  const t = useTranslations('events.page.photos');
  const router = useRouter();
  const inputId = useId();
  const [state, setState] = useState<'idle' | 'uploading' | 'failed' | 'done' | 'added'>('idle');

  const upload = async (file: File): Promise<void> => {
    setState('uploading');
    const body = new FormData();
    body.set('ownerType', 'event');
    body.set('ownerId', eventId);
    body.set('file', file);
    try {
      const response = await fetch('/api/media', {
        method: 'POST',
        body,
        headers: { [CSRF_HEADER]: readCsrfCookie() },
      });
      if (!response.ok) {
        setState('failed');
        return;
      }
      // TASK-175 (q1283): say whether it shows now or waits for review.
      const answer = (await response.json().catch(() => null)) as { status?: unknown } | null;
      setState(answer?.status === 'approved' ? 'added' : 'done');
      router.refresh();
    } catch {
      setState('failed');
    }
  };

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={inputId} className="text-sm font-medium">
        {t('upload')}
      </label>
      <input
        id={inputId}
        type="file"
        accept="image/*,video/*"
        disabled={state === 'uploading'}
        onChange={(change) => {
          const file = change.target.files?.[0];
          if (file !== undefined) void upload(file);
        }}
        className="text-sm"
      />
      {state === 'done' ? <output className="text-xs">{t('uploaded')}</output> : null}
      {state === 'added' ? <output className="text-xs">{t('added')}</output> : null}
      {state === 'failed' ? (
        <p role="alert" className="text-xs text-danger">
          {t('failed')}
        </p>
      ) : null}
    </div>
  );
}
