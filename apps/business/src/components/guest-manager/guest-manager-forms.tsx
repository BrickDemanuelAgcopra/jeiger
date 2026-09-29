'use client';

/**
 * The Guest Manager's back-office forms (P97d · `RST-2`; feature map §22 row 3).
 *
 * Each is one Server Action's form. Two of them — a text and a to-go order —
 * are the ones whose refusal is expected (the add-on, the daily cap, a thread
 * past its window) and whose words are worth keeping, so they dispatch from
 * `onSubmit` in a transition ({@link KeptForm}): React 19 resets a
 * `<form action>` when the action settles, a refusal included (P88e), and a
 * host told "try again" must not find the message gone. They keep `action`
 * for a browser with no JavaScript and empty themselves on success only.
 *
 * Every form is drawn whatever the plan says: the API's refusal is the answer
 * (P81b), because `can()`'s category step needs context only the write has.
 */

import { useActionState, useEffect, useId, useRef, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import type {
  GuestManagerRules,
  GuestManagerSettings,
  ReservationShift,
  ToGoActionName,
} from '@jeiger/contracts';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  cancelToGo,
  captureGuestEmail,
  copyShift,
  createToGoOrder,
  forgetGuestEmail,
  markToGoReady,
  pickUpToGo,
  saveGuestManagerSettings,
  saveGuestProfile,
  saveVisitNote,
  sendGuestText,
} from '@/actions/guest-manager.actions';
import { ActionForm, Submit, type ConsoleAction } from '@/components/action-form';
import { FormMessage } from '@/components/form-message';
import type { TextSubject } from '@/lib/guest-manager';

/** A labelled textarea; `@jeiger/ui` has none (the listing editor's reasoning). */
function NoteField({
  name,
  label,
  hint,
  defaultValue,
  maxLength,
  rows = 3,
  required = false,
  testId,
}: {
  readonly name: string;
  readonly label: string;
  readonly hint?: string;
  readonly defaultValue?: string | null;
  readonly maxLength: number;
  readonly rows?: number;
  readonly required?: boolean;
  readonly testId?: string;
}): React.JSX.Element {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="type-label block">
        {label}
      </label>
      <textarea
        id={id}
        name={name}
        rows={rows}
        maxLength={maxLength}
        required={required}
        defaultValue={defaultValue ?? ''}
        aria-describedby={hint === undefined ? undefined : `${id}-hint`}
        className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground"
        data-testid={testId}
      />
      {hint === undefined ? null : (
        <p id={`${id}-hint`} className="text-xs text-foreground-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

/**
 * A form that survives its own refusal: dispatched from `onSubmit` so React
 * does not reset it, emptied by hand once the write succeeds.
 */
function KeptForm<T>({
  action,
  csrfField,
  hidden,
  success,
  label,
  submit,
  submitTestId,
  children,
}: {
  readonly action: ConsoleAction<T>;
  readonly csrfField: React.ReactNode;
  readonly hidden: Readonly<Record<string, string>>;
  readonly success: string;
  readonly label: string;
  readonly submit: string;
  readonly submitTestId: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const [state, dispatch, pending] = useActionState<ActionResult<T> | undefined, FormData>(
    action,
    IDLE,
  );
  const [, startTransition] = useTransition();
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state?.ok === true) form.current?.reset();
  }, [state]);

  return (
    <form
      ref={form}
      action={dispatch}
      aria-label={label}
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => {
          dispatch(data);
        });
      }}
    >
      {csrfField}
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {children}
      <Button type="submit" loading={pending} data-testid={submitTestId}>
        {submit}
      </Button>
      <FormMessage state={state} success={success} />
    </form>
  );
}

/* -------------------------------------------------------------- guestbook */

export function GuestProfileForm({
  businessId,
  guestId,
  tags,
  note,
  noteMax,
  csrfField,
}: {
  readonly businessId: string;
  readonly guestId: string;
  readonly tags: readonly string[];
  readonly note: string | null;
  readonly noteMax: number;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('reservations.guests');
  return (
    <ActionForm
      action={saveGuestProfile}
      csrfField={csrfField}
      hidden={{ businessId, guestId }}
      success={t('saved')}
      label={t('profileTitle')}
    >
      <Input
        name="tags"
        label={t('tags')}
        hint={t('tagsHint')}
        defaultValue={tags.join(', ')}
        data-testid="guest-tags"
      />
      <NoteField
        name="note"
        label={t('note')}
        hint={t('noteHint')}
        defaultValue={note}
        maxLength={noteMax}
        testId="guest-note"
      />
      <Submit data-testid="guest-save">{t('save')}</Submit>
    </ActionForm>
  );
}

/**
 * The address a guest gave, and their consent. With one on file the form is
 * "forget it" (never gated); without, it asks for both the address and the box.
 */
export function GuestEmailForm({
  businessId,
  guestId,
  email,
  csrfField,
}: {
  readonly businessId: string;
  readonly guestId: string;
  readonly email: string | null;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('reservations.guests');
  if (email !== null) {
    return (
      <ActionForm
        action={forgetGuestEmail}
        csrfField={csrfField}
        hidden={{ businessId, guestId }}
        label={t('forgetLabel')}
      >
        <p className="text-sm">
          {t('emailOnFile')} <span data-testid="guest-email">{email}</span>
        </p>
        <Submit variant="secondary" data-testid="guest-forget-email">
          {t('forget')}
        </Submit>
      </ActionForm>
    );
  }
  return (
    <ActionForm
      action={captureGuestEmail}
      csrfField={csrfField}
      hidden={{ businessId, guestId }}
      label={t('captureLabel')}
    >
      <Input
        name="email"
        type="email"
        label={t('email')}
        autoComplete="off"
        required
        data-testid="guest-email-input"
      />
      <Checkbox
        name="consent"
        value="on"
        label={t('consent')}
        description={t('consentHint')}
        data-testid="guest-email-consent"
      />
      <Submit data-testid="guest-capture-email">{t('capture')}</Submit>
    </ActionForm>
  );
}

/* ----------------------------------------------------------- visit notes */

/** A note on this visit, from the floor's chosen table. An empty box removes it. */
export function VisitNoteForm({
  businessId,
  seatingId,
  note,
  noteMax,
  csrfField,
}: {
  readonly businessId: string;
  readonly seatingId: string;
  readonly note: string | null;
  readonly noteMax: number;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('reservations.floor');
  return (
    <ActionForm
      action={saveVisitNote}
      csrfField={csrfField}
      hidden={{ businessId, seatingId }}
      success={t('visitNoteSaved')}
      label={t('visitNote')}
    >
      <NoteField
        name="note"
        label={t('visitNote')}
        hint={t('visitNoteHint')}
        defaultValue={note}
        maxLength={noteMax}
        rows={2}
        testId="floor-visit-note"
      />
      <Submit variant="secondary" data-testid="floor-visit-note-save">
        {t('visitNoteSave')}
      </Submit>
    </ActionForm>
  );
}

/* ------------------------------------------------------------------ texts */

export function TextComposer({
  businessId,
  subject,
  bodyMax,
  csrfField,
}: {
  readonly businessId: string;
  readonly subject: TextSubject;
  readonly bodyMax: number;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('reservations.texts');
  return (
    <KeptForm
      action={sendGuestText}
      csrfField={csrfField}
      hidden={{ businessId, subjectType: subject.subjectType, subjectId: subject.subjectId }}
      success={t('sent')}
      label={t('composer')}
      submit={t('send')}
      submitTestId="text-send"
    >
      <NoteField
        name="body"
        label={t('body')}
        hint={t('bodyHint', { max: bodyMax })}
        maxLength={bodyMax}
        required
        testId="text-body"
      />
    </KeptForm>
  );
}

/* ------------------------------------------------------------------ to-go */

export function ToGoForm({
  businessId,
  defaultPickup,
  itemsMax,
  csrfField,
}: {
  readonly businessId: string;
  /** `YYYY-MM-DDTHH:mm` in the listing's zone. */
  readonly defaultPickup: string;
  readonly itemsMax: number;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('reservations.toGo');
  return (
    <KeptForm
      action={createToGoOrder}
      csrfField={csrfField}
      hidden={{ businessId }}
      success={t('taken')}
      label={t('takeTitle')}
      submit={t('take')}
      submitTestId="to-go-take"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          name="guestName"
          label={t('guestName')}
          required
          maxLength={80}
          data-testid="to-go-name"
        />
        <Input
          name="phone"
          type="tel"
          label={t('phone')}
          hint={t('phoneHint')}
          data-testid="to-go-phone"
        />
        <Input
          name="pickupAt"
          type="datetime-local"
          label={t('pickupAt')}
          defaultValue={defaultPickup}
          required
          data-testid="to-go-pickup"
        />
      </div>
      <NoteField
        name="items"
        label={t('items')}
        hint={t('itemsHint')}
        maxLength={itemsMax}
        required
        testId="to-go-items"
      />
    </KeptForm>
  );
}

const TO_GO_ACTS: Readonly<Record<ToGoActionName, ConsoleAction<unknown>>> = {
  ready: markToGoReady as ConsoleAction<unknown>,
  pick_up: pickUpToGo as ConsoleAction<unknown>,
  cancel: cancelToGo as ConsoleAction<unknown>,
};

/** The acts `toGoActionsFor(order.status)` offers, decided by the page. */
export function ToGoActions({
  businessId,
  orderId,
  offered,
  csrfField,
}: {
  readonly businessId: string;
  readonly orderId: string;
  readonly offered: readonly ToGoActionName[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element | null {
  const t = useTranslations('reservations.toGo.actions');
  if (offered.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {offered.map((action) => (
        <ActionForm
          key={action}
          action={TO_GO_ACTS[action]}
          csrfField={csrfField}
          hidden={{ businessId, orderId }}
          className="contents"
          label={t(action)}
        >
          <Submit
            variant={action === 'cancel' ? 'secondary' : 'primary'}
            data-testid={`to-go-${action}`}
          >
            {t(action)}
          </Submit>
        </ActionForm>
      ))}
    </div>
  );
}

/* --------------------------------------------------------------- settings */

export function GuestManagerSettingsForm({
  businessId,
  settings,
  rules,
  maxMinutes,
  csrfField,
}: {
  readonly businessId: string;
  readonly settings: GuestManagerSettings;
  readonly rules: GuestManagerRules;
  readonly maxMinutes: number;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('reservations.gmSettings');
  // The stored value is offered even if the platform has since switched it off,
  // so saving the auto-remove half never silently changes the till (P90e).
  const providers = rules.posProviders.includes(settings.posProvider)
    ? rules.posProviders
    : [settings.posProvider, ...rules.posProviders];
  return (
    <ActionForm
      action={saveGuestManagerSettings}
      csrfField={csrfField}
      hidden={{ businessId }}
      success={t('saved')}
      label={t('title')}
    >
      <Checkbox
        name="autoNoShow"
        value="on"
        defaultChecked={settings.autoNoShowMinutes !== null}
        label={t('autoNoShow')}
        description={t('autoNoShowHint', { grace: rules.noShowGraceMinutes })}
        data-testid="gm-auto-no-show"
      />
      <Input
        name="autoNoShowMinutes"
        type="number"
        inputMode="numeric"
        min={rules.noShowGraceMinutes}
        max={maxMinutes}
        label={t('autoNoShowMinutes')}
        hint={t('autoNoShowMinutesHint', { min: rules.noShowGraceMinutes, max: maxMinutes })}
        defaultValue={String(settings.autoNoShowMinutes ?? Math.max(rules.noShowGraceMinutes, 30))}
        containerClassName="max-w-56"
        data-testid="gm-auto-no-show-minutes"
      />
      <Select
        name="posProvider"
        label={t('pos')}
        hint={t('posHint')}
        defaultValue={settings.posProvider}
        options={providers.map((key) => ({
          value: key,
          label: key === 'none' ? t('posNone') : key,
        }))}
        containerClassName="max-w-56"
        data-testid="gm-pos"
      />
      <Submit data-testid="gm-save">{t('save')}</Submit>
    </ActionForm>
  );
}

/* ------------------------------------------------------------------ shifts */

/** Copy one shift under a new name; the copy starts inactive (q874). */
export function ShiftCopyForm({
  businessId,
  shifts,
  csrfField,
}: {
  readonly businessId: string;
  readonly shifts: readonly ReservationShift[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('reservations.shifts');
  return (
    <ActionForm
      action={copyShift}
      csrfField={csrfField}
      hidden={{ businessId }}
      success={t('copied')}
      label={t('copyTitle')}
    >
      <div className="flex flex-wrap items-end gap-3">
        <Select
          name="shiftId"
          label={t('copyFrom')}
          options={shifts.map((shift) => ({ value: shift.id, label: shift.name }))}
          containerClassName="max-w-56"
          data-testid="shift-copy-from"
        />
        <Input
          name="name"
          label={t('copyName')}
          required
          maxLength={60}
          containerClassName="max-w-56"
          data-testid="shift-copy-name"
        />
        <Submit variant="secondary" data-testid="shift-copy">
          {t('copy')}
        </Submit>
      </div>
    </ActionForm>
  );
}
