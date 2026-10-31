'use client';

/**
 * The door of a Meetup (TASK-223 · `RSVP-3` for a Meetup's guests; PRD §12
 * q1343).
 *
 * - **`MeetupAttendeeCode`** — on the live page, for a guest who is going: a
 *   button that mints their code (signed in, or with the guest pass the page's
 *   cookie holds). The ticket page's rule: minting **replaces** the last code,
 *   so it is a press, never a render, and the token lives in this component's
 *   state alone. The QR carries the bare token, drawn by the ticket's `QrCode`.
 * - **`MeetupDoorScan`** — on the hosts' guest list: the typed field is the
 *   control and the camera fills it (the door console's `CameraScanner`).
 * - **`GuestCheckIn`** — Check in / Undo beside a guest who is going.
 *
 * The window and every refusal are the API's; a refusal is worded by the
 * ticket's and the door's own `refused.*` copy.
 */

import { useCallback, useEffect, useId, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import { meetupGuestMayCheckIn, type MeetupGuestRow } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { checkInMeetupGuest, mintMeetupCode, scanMeetupCode } from '@/actions/meetup-rsvp.actions';
import { QrCode } from '@/components/events/attendee-code';
import { CameraScanner } from '@/components/events/door-console';
import { EventFields } from '@/components/events/event-fields';
import { FormError } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { CHECK_IN_REFUSALS, looksScannable } from '@/lib/attendance-view';
import { isKnownRefusal } from '@/lib/refusal-copy';

/* ----------------------------------------------------------------- the guest */

export function MeetupAttendeeCode({
  csrf,
  eventId,
}: {
  readonly csrf: string;
  readonly eventId: string;
}): React.JSX.Element {
  const t = useTranslations('events.meetupCheckIn');
  const ticket = useTranslations('events.ticket');
  const { result, pending, formProps } = useKeptForm(mintMeetupCode);
  const token = result?.ok === true ? result.data.token : null;

  return (
    <div className="flex flex-col gap-3" data-testid="meetup-attendee-code">
      <form {...formProps} className="flex flex-col gap-2">
        <EventFields csrf={csrf} eventId={eventId} />
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          loading={pending}
          className="self-start"
          data-testid="meetup-mint-code"
        >
          {token === null ? t('showCode') : ticket('showAgain')}
        </Button>
        <Refusal result={result} namespace="events.ticket" testId="meetup-code-refusal" />
      </form>
      {token === null ? (
        <p className="type-body-sm text-foreground-muted">{t('codeExplain')}</p>
      ) : (
        <>
          <QrCode value={token} label={ticket('qrLabel')} />
          <div className="flex flex-col gap-1">
            <p className="type-label">{ticket('typedLabel')}</p>
            <code
              className="break-all rounded-md border border-border bg-surface-muted px-3 py-2 font-mono text-sm"
              data-testid="meetup-attendee-token"
            >
              {token}
            </code>
          </div>
          <p className="type-body-sm text-foreground-muted">{ticket('replaced')}</p>
        </>
      )}
    </div>
  );
}

/* ----------------------------------------------------------------- the hosts */

export function MeetupDoorScan({
  csrf,
  eventId,
}: {
  readonly csrf: string;
  readonly eventId: string;
}): React.JSX.Element {
  const t = useTranslations('events.meetupCheckIn');
  const router = useRouter();
  const fieldId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const { result, pending, formProps } = useKeptForm(scanMeetupCode, { resetOnSuccess: true });

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  /** The camera fills the field and submits; everything else is the field. */
  const onDetected = useCallback((token: string) => {
    if (inputRef.current === null || !looksScannable(token)) return;
    if (inputRef.current.value === token) return;
    inputRef.current.value = token;
    formRef.current?.requestSubmit();
  }, []);

  return (
    <section className="flex flex-col gap-2" aria-labelledby={`${fieldId}-heading`}>
      <h3 id={`${fieldId}-heading`} className="type-label">
        {t('scanHeading')}
      </h3>
      <form ref={formRef} {...formProps} className="flex flex-col gap-2">
        <EventFields csrf={csrf} eventId={eventId} />
        <Input
          ref={inputRef}
          id={fieldId}
          name="token"
          label={t('codeLabel')}
          hint={t('codeHint')}
          autoComplete="off"
          spellCheck={false}
          containerClassName="max-w-md"
          data-testid="meetup-scan-token"
        />
        <Button
          type="submit"
          size="sm"
          loading={pending}
          className="self-start"
          data-testid="meetup-scan-submit"
        >
          {t('check')}
        </Button>
      </form>
      {result?.ok === true ? (
        <output className="block text-sm text-success" data-testid="meetup-scan-result">
          {result.data.alreadyCheckedIn
            ? t('alreadyIn', { name: result.data.guest.name })
            : t('checkedIn', { name: result.data.guest.name })}
        </output>
      ) : (
        <Refusal result={result} namespace="events.door" testId="meetup-scan-refusal" />
      )}
      <CameraScanner onDetected={onDetected} />
    </section>
  );
}

export function GuestCheckIn({
  csrf,
  eventId,
  guest,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly guest: MeetupGuestRow;
}): React.JSX.Element | null {
  const t = useTranslations('events.meetupCheckIn');
  const router = useRouter();
  const { result, pending, formProps } = useKeptForm(checkInMeetupGuest);
  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);
  // q1343: a participant answers through the cost share; only a guest who is going has a door.
  if (guest.source === 'participant' || guest.status === 'unsubscribed') return null;
  if (!meetupGuestMayCheckIn(guest.status)) return null;
  const checkedIn = guest.checkedInAt !== null;
  return (
    <div className="flex flex-col gap-1">
      <form {...formProps} className="flex flex-wrap items-center gap-2">
        <EventFields csrf={csrf} eventId={eventId} />
        <input type="hidden" name="guestId" value={guest.id} />
        <input type="hidden" name="mode" value={checkedIn ? 'undo' : 'in'} />
        {checkedIn ? (
          <span className="text-xs text-success" data-testid="meetup-guest-checked-in">
            {t('inAt', { at: new Date(guest.checkedInAt ?? '') })}
          </span>
        ) : null}
        <Button
          type="submit"
          size="sm"
          variant={checkedIn ? 'ghost' : 'secondary'}
          loading={pending}
          aria-label={
            checkedIn ? t('undoFor', { name: guest.name }) : t('checkInFor', { name: guest.name })
          }
        >
          {checkedIn ? t('undo') : t('checkIn')}
        </Button>
      </form>
      <Refusal result={result} namespace="events.door" testId="meetup-check-in-refusal" />
    </div>
  );
}

/* ------------------------------------------------------------------ helpers */

function Refusal<T>({
  result,
  namespace,
  testId,
}: {
  readonly result: ActionResult<T> | undefined;
  readonly namespace: 'events.ticket' | 'events.door';
  readonly testId: string;
}): React.JSX.Element | null {
  const t = useTranslations(namespace);
  if (result === undefined || result.ok) return null;
  if (!isKnownRefusal(CHECK_IN_REFUSALS, result.code)) return <FormError result={result} />;
  return (
    <p role="alert" className="text-sm text-danger" data-testid={testId}>
      {t(`refused.${result.code ?? ''}`)}
    </p>
  );
}
