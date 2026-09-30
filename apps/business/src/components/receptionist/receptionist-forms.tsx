'use client';

/**
 * The AI Receptionist console's forms (P99c · `AIP-1`; feature map §23).
 *
 * Every form **dispatches from `onSubmit` in a transition** (P88e): a refusal
 * is expected here — the add-on not on the owner's plan, the flag off, a
 * voice that cannot speak a chosen language, "after hours" with no number to
 * ring — and a FAQ typed in full must survive "try again". The pressed button
 * travels as the submitter (`new FormData(form, submitter)`, P90c), because
 * "Save" and "Save and switch on" are one form. `action` stays for a browser
 * with no JavaScript.
 *
 * Every form is drawn whatever the plan says; the write answers (P81b).
 */

import { useActionState, useId, useRef, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import {
  RECEPTIONIST_MAX_EXTRA_LANGUAGES,
  RECEPTIONIST_MAX_FAQ,
  RECEPTIONIST_MAX_LEAD_QUESTIONS,
  RECEPTIONIST_MODES,
  type ReceptionistCatalogue,
  type ReceptionistSettingsWrite,
} from '@jeiger/contracts';
import { Button, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  disableReceptionist,
  getReceptionistNumber,
  releaseReceptionistNumber,
  saveReceptionistSettings,
  setCallerBlocked,
} from '@/actions/receptionist.actions';
import type { ConsoleAction } from '@/components/action-form';
import { FormMessage } from '@/components/form-message';
import { SETTINGS_FIELDS, mainGreetingOf } from '@/lib/receptionist';

function errorOf(state: ActionResult<unknown> | undefined, path: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((error) => error.path === path)?.message;
}

/** A form dispatched in a transition, so React does not reset it on a refusal. */
function useKeptAction<T>(action: ConsoleAction<T>) {
  const [state, dispatch, pending] = useActionState<ActionResult<T> | undefined, FormData>(
    action,
    IDLE,
  );
  const [, startTransition] = useTransition();
  const onSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const data = new FormData(event.currentTarget, submitter);
    startTransition(() => {
      dispatch(data);
    });
  };
  return { state, dispatch, pending, onSubmit };
}

/** A labelled textarea; `@jeiger/ui` has none (the listing editor's reasoning). */
function TextArea({
  name,
  label,
  hint,
  defaultValue,
  maxLength,
  rows = 2,
  error,
  testId,
}: {
  readonly name: string;
  readonly label: string;
  readonly hint?: string;
  readonly defaultValue?: string;
  readonly maxLength: number;
  readonly rows?: number;
  readonly error?: string | undefined;
  readonly testId?: string;
}): React.JSX.Element {
  const id = useId();
  const described =
    error !== undefined ? `${id}-error` : hint === undefined ? undefined : `${id}-hint`;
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
        defaultValue={defaultValue ?? ''}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={described}
        className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground"
        data-testid={testId}
      />
      {error === undefined ? (
        hint === undefined ? null : (
          <p id={`${id}-hint`} className="text-xs text-foreground-muted">
            {hint}
          </p>
        )
      ) : (
        <p id={`${id}-error`} role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** A native checkbox labelled by `htmlFor`, its hint outside the label (P90e). */
function Tick({
  name,
  value,
  label,
  hint,
  defaultChecked,
  testId,
}: {
  readonly name: string;
  readonly value?: string;
  readonly label: string;
  readonly hint?: string;
  readonly defaultChecked: boolean;
  readonly testId?: string;
}): React.JSX.Element {
  const id = useId();
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="checkbox"
          name={name}
          {...(value === undefined ? {} : { value })}
          defaultChecked={defaultChecked}
          aria-describedby={hint === undefined ? undefined : `${id}-hint`}
          className="size-4"
          data-testid={testId}
        />
        <label htmlFor={id} className="text-sm">
          {label}
        </label>
      </div>
      {hint === undefined ? null : (
        <p id={`${id}-hint`} className="ms-6 text-xs text-foreground-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

/** Rows a person adds and removes: stable keys in state, values in the inputs (P98b). */
function useRows(initial: number, max: number) {
  const next = useRef(initial);
  const [keys, setKeys] = useState<number[]>(() => Array.from({ length: initial }, (_, i) => i));
  return {
    keys,
    add: (): void => {
      if (keys.length >= max) return;
      const key = next.current;
      next.current += 1;
      setKeys([...keys, key]);
    },
    remove: (key: number): void => {
      setKeys(keys.filter((candidate) => candidate !== key));
    },
  };
}

/* ------------------------------------------------------------ settings */

export function ReceptionistSettingsForm({
  businessId,
  settings,
  catalogue,
  csrfField,
}: {
  readonly businessId: string;
  readonly settings: ReceptionistSettingsWrite;
  readonly catalogue: ReceptionistCatalogue;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('receptionist.settings');
  const { state, dispatch, pending, onSubmit } = useKeptAction(saveReceptionistSettings);
  const faq = useRows(settings.faq.length, RECEPTIONIST_MAX_FAQ);
  const leads = useRows(settings.leadQuestions.length, RECEPTIONIST_MAX_LEAD_QUESTIONS);
  const [locale, setLocale] = useState(settings.locale);
  const [recording, setRecording] = useState(settings.recording);
  const languagesId = useId();

  const languageLabel = new Map(catalogue.languages.map((l) => [l.locale.toLowerCase(), l.label]));
  const labelOf = (tag: string): string => languageLabel.get(tag.toLowerCase()) ?? tag;
  const spoken = catalogue.spoken.find(
    (line) => line.locale.toLowerCase() === locale.toLowerCase(),
  );
  const extraOffered = catalogue.languages.filter(
    (language) => language.locale.toLowerCase() !== locale.toLowerCase(),
  );
  const chosenExtras = new Set(settings.languages.map((tag) => tag.toLowerCase()));
  const languagesError = errorOf(state, SETTINGS_FIELDS.languages);

  return (
    <form
      action={dispatch}
      onSubmit={onSubmit}
      aria-label={t('formLabel')}
      className="space-y-6"
      data-testid="receptionist-settings-form"
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name={SETTINGS_FIELDS.faqCount} value={String(faq.keys.length)} />
      <input type="hidden" name={SETTINGS_FIELDS.leadCount} value={String(leads.keys.length)} />

      <fieldset className="space-y-4">
        <legend className="type-h4">{t('answering')}</legend>
        <Select
          name={SETTINGS_FIELDS.mode}
          label={t('mode')}
          hint={t('modeHint')}
          defaultValue={settings.mode}
          options={RECEPTIONIST_MODES.map((mode) => ({ value: mode, label: t(`modes.${mode}`) }))}
          data-testid="receptionist-mode"
        />
        <Input
          name={SETTINGS_FIELDS.transferNumber}
          type="tel"
          label={t('transferNumber')}
          hint={t('transferNumberHint')}
          defaultValue={settings.transferNumber ?? ''}
          maxLength={20}
          error={errorOf(state, SETTINGS_FIELDS.transferNumber)}
          data-testid="receptionist-transfer"
        />
      </fieldset>

      <fieldset className="space-y-4">
        <legend className="type-h4">{t('voiceAndLanguages')}</legend>
        <Input
          name={SETTINGS_FIELDS.agentName}
          label={t('agentName')}
          hint={t('agentNameHint')}
          required
          maxLength={40}
          defaultValue={settings.agentName}
          error={errorOf(state, SETTINGS_FIELDS.agentName)}
          data-testid="receptionist-agent-name"
        />
        <Select
          name={SETTINGS_FIELDS.locale}
          label={t('locale')}
          value={locale}
          onChange={setLocale}
          options={catalogue.languages.map((language) => ({
            value: language.locale,
            label: language.label,
          }))}
          data-testid="receptionist-locale"
        />
        {errorOf(state, SETTINGS_FIELDS.locale) === undefined ? null : (
          <p role="alert" className="text-xs text-danger">
            {errorOf(state, SETTINGS_FIELDS.locale)}
          </p>
        )}
        <fieldset
          className="space-y-2"
          aria-describedby={
            languagesError === undefined ? `${languagesId}-hint` : `${languagesId}-error`
          }
        >
          <legend className="type-label">{t('languages')}</legend>
          <p id={`${languagesId}-hint`} className="text-xs text-foreground-muted">
            {t('languagesHint', { max: RECEPTIONIST_MAX_EXTRA_LANGUAGES })}
          </p>
          {extraOffered.length === 0 ? (
            <p className="text-sm text-foreground-muted">{t('noOtherLanguages')}</p>
          ) : (
            extraOffered.map((language) => (
              <Tick
                key={`${locale}-${language.locale}`}
                name={SETTINGS_FIELDS.languages}
                value={language.locale}
                label={language.label}
                defaultChecked={chosenExtras.has(language.locale.toLowerCase())}
                testId={`receptionist-language-${language.locale}`}
              />
            ))
          )}
          {languagesError === undefined ? null : (
            <p id={`${languagesId}-error`} role="alert" className="text-xs text-danger">
              {languagesError}
            </p>
          )}
        </fieldset>
        <Select
          name={SETTINGS_FIELDS.voice}
          label={t('voice')}
          hint={t('voiceHint')}
          defaultValue={settings.voice}
          options={catalogue.voices.map((voice) => ({
            value: voice.key,
            label: t('voiceOption', {
              voice: voice.label,
              languages: voice.locales.map(labelOf).join(', '),
            }),
          }))}
          data-testid="receptionist-voice"
        />
        {errorOf(state, SETTINGS_FIELDS.voice) === undefined ? null : (
          <p role="alert" className="text-xs text-danger" data-testid="receptionist-voice-error">
            {errorOf(state, SETTINGS_FIELDS.voice)}
          </p>
        )}
        <TextArea
          key={`greeting-${locale}`}
          name={SETTINGS_FIELDS.greeting}
          label={t('greeting', { language: labelOf(locale) })}
          hint={
            spoken === undefined
              ? t('greetingHintNoDefault')
              : t('greetingHint', { greeting: spoken.greeting })
          }
          defaultValue={
            locale.toLowerCase() === settings.locale.toLowerCase() ? mainGreetingOf(settings) : ''
          }
          maxLength={400}
          error={errorOf(state, SETTINGS_FIELDS.greeting)}
          testId="receptionist-greeting"
        />
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="type-h4">{t('faqTitle')}</legend>
        <p className="text-xs text-foreground-muted">{t('faqHint')}</p>
        {faq.keys.map((key, index) => {
          const stored = settings.faq[key];
          return (
            <div
              key={key}
              className="space-y-2 rounded-md border border-border p-3"
              data-testid={`receptionist-faq-${String(index)}`}
            >
              <Input
                name={SETTINGS_FIELDS.faqQuestion(index)}
                label={t('faqQuestion', { n: index + 1 })}
                maxLength={200}
                defaultValue={stored?.question ?? ''}
                error={errorOf(state, SETTINGS_FIELDS.faqQuestion(index))}
              />
              <TextArea
                name={SETTINGS_FIELDS.faqAnswer(index)}
                label={t('faqAnswer', { n: index + 1 })}
                maxLength={800}
                defaultValue={stored?.answer ?? ''}
                error={errorOf(state, SETTINGS_FIELDS.faqAnswer(index))}
              />
              <Button type="button" variant="ghost" size="sm" onClick={() => faq.remove(key)}>
                {t('faqRemove', { n: index + 1 })}
              </Button>
            </div>
          );
        })}
        {faq.keys.length < RECEPTIONIST_MAX_FAQ ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={faq.add}
            data-testid="receptionist-faq-add"
          >
            {t('faqAdd')}
          </Button>
        ) : null}
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="type-h4">{t('leadTitle')}</legend>
        <p className="text-xs text-foreground-muted">{t('leadHint')}</p>
        {leads.keys.map((key, index) => (
          <div
            key={key}
            className="flex items-end gap-2"
            data-testid={`receptionist-lead-${String(index)}`}
          >
            <div className="min-w-0 flex-1">
              <Input
                name={SETTINGS_FIELDS.leadQuestion(index)}
                label={t('leadQuestion', { n: index + 1 })}
                maxLength={200}
                defaultValue={settings.leadQuestions[key] ?? ''}
                error={errorOf(state, SETTINGS_FIELDS.leadQuestion(index))}
              />
            </div>
            <Button type="button" variant="ghost" size="sm" onClick={() => leads.remove(key)}>
              {t('leadRemove', { n: index + 1 })}
            </Button>
          </div>
        ))}
        {leads.keys.length < RECEPTIONIST_MAX_LEAD_QUESTIONS ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={leads.add}
            data-testid="receptionist-lead-add"
          >
            {t('leadAdd')}
          </Button>
        ) : null}
      </fieldset>

      <fieldset className="space-y-4">
        <legend className="type-h4">{t('recordingAndLinks')}</legend>
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <input
              id={`${languagesId}-recording`}
              type="checkbox"
              name={SETTINGS_FIELDS.recording}
              checked={recording}
              onChange={(event) => setRecording(event.currentTarget.checked)}
              aria-describedby={`${languagesId}-recording-hint`}
              className="size-4"
              data-testid="receptionist-recording"
            />
            <label htmlFor={`${languagesId}-recording`} className="text-sm">
              {t('recording')}
            </label>
          </div>
          <p
            id={`${languagesId}-recording-hint`}
            className="ms-6 text-xs text-foreground-muted"
            data-testid="receptionist-disclosure"
          >
            {recording && spoken !== undefined
              ? t('recordingOn', { disclosure: spoken.recordingDisclosure })
              : t('recordingOff')}
          </p>
        </div>
        <Input
          name={SETTINGS_FIELDS.appointmentUrl}
          type="url"
          label={t('appointmentUrl')}
          hint={t('appointmentUrlHint')}
          maxLength={1000}
          defaultValue={settings.appointmentUrl ?? ''}
          error={errorOf(state, SETTINGS_FIELDS.appointmentUrl)}
          data-testid="receptionist-appointment-url"
        />
      </fieldset>

      <div className="flex flex-wrap gap-3">
        <Button
          type="submit"
          name={SETTINGS_FIELDS.intent}
          value="save"
          variant={settings.enabled ? 'primary' : 'secondary'}
          loading={pending}
          data-testid="receptionist-save"
        >
          {t('save')}
        </Button>
        {settings.enabled ? null : (
          <Button
            type="submit"
            name={SETTINGS_FIELDS.intent}
            value="switch_on"
            loading={pending}
            data-testid="receptionist-switch-on"
          >
            {t('saveAndSwitchOn')}
          </Button>
        )}
      </div>
      <FormMessage state={state} success={t('saved')} />
    </form>
  );
}

/* ------------------------------------------------------------- on / off */

export function SwitchOffForm({
  businessId,
  csrfField,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('receptionist.status');
  const { state, dispatch, pending, onSubmit } = useKeptAction(disableReceptionist);
  return (
    <form action={dispatch} onSubmit={onSubmit} aria-label={t('switchOff')} className="space-y-2">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <Button
        type="submit"
        variant="secondary"
        loading={pending}
        data-testid="receptionist-switch-off"
      >
        {t('switchOff')}
      </Button>
      <FormMessage state={state} />
    </form>
  );
}

/* --------------------------------------------------------------- number */

function mintKey(): string {
  return `receptionist-number-${crypto.randomUUID()}`;
}

export function GetNumberForm({
  businessId,
  csrfField,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('receptionist.number');
  const [state, dispatch, pending] = useActionState(getReceptionistNumber, IDLE);
  const [, startTransition] = useTransition();
  // The key belongs to the purchase: kept on a retry of the same area code,
  // replaced when the person asks for a different one (P88d's rule).
  const key = useRef<{ value: string; areaCode: string } | null>(null);
  return (
    <form
      action={dispatch}
      aria-label={t('get')}
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const areaCode = String(data.get('areaCode') ?? '').trim();
        if (key.current === null || key.current.areaCode !== areaCode) {
          key.current = { value: mintKey(), areaCode };
        }
        data.set('idempotencyKey', key.current.value);
        startTransition(() => {
          dispatch(data);
        });
      }}
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <Input
        name="areaCode"
        inputMode="numeric"
        label={t('areaCode')}
        hint={t('areaCodeHint')}
        maxLength={5}
        pattern="[0-9]*"
        error={errorOf(state, 'areaCode')}
        data-testid="receptionist-area-code"
      />
      <Button type="submit" loading={pending} data-testid="receptionist-get-number">
        {t('get')}
      </Button>
      <FormMessage state={state} />
    </form>
  );
}

export function ReleaseNumberForm({
  businessId,
  number,
  csrfField,
}: {
  readonly businessId: string;
  readonly number: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('receptionist.number');
  const { state, dispatch, pending, onSubmit } = useKeptAction(releaseReceptionistNumber);
  return (
    <form
      action={dispatch}
      onSubmit={onSubmit}
      aria-label={t('release', { number })}
      className="space-y-2"
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <Button
        type="submit"
        variant="danger"
        size="sm"
        loading={pending}
        data-testid="receptionist-release-number"
      >
        {t('release', { number })}
      </Button>
      <FormMessage state={state} />
    </form>
  );
}

/* --------------------------------------------------------------- caller */

export function CallerBlockForm({
  businessId,
  callId,
  verb,
  csrfField,
}: {
  readonly businessId: string;
  readonly callId: string;
  readonly verb: 'block' | 'unblock';
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('receptionist.call');
  const { state, dispatch, pending, onSubmit } = useKeptAction(setCallerBlocked);
  return (
    <form action={dispatch} onSubmit={onSubmit} aria-label={t(verb)} className="space-y-2">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="callId" value={callId} />
      <input type="hidden" name="verb" value={verb} />
      <Button
        type="submit"
        variant={verb === 'block' ? 'danger' : 'secondary'}
        size="sm"
        loading={pending}
        data-testid={`receptionist-${verb}`}
      >
        {t(verb)}
      </Button>
      <FormMessage state={state} />
    </form>
  );
}
