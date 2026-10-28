'use client';

/**
 * The event organizer's broadcast composer (`NOT-1`, `SOC-4`; P88d ·
 * TASK-088d; feature map §32 "all members, attendees, RSVP yes/maybe/waitlist,
 * custom segments").
 *
 * ## The audience picker shows the count it will reach
 *
 * Each rule audience carries the number `GET /broadcasts/audience` answered
 * when the page rendered, so "Going · 12 people" is the API's own count, not
 * one this screen worked out. A custom segment's count is the number ticked,
 * and the people offered are the event's attendees and live queue
 * (`eventPickablePeople`); the API re-checks every one at the send.
 *
 * An audience whose count is **0** cannot be sent to — the API would answer
 * 422 `empty_audience` — so the button is disabled with a sentence saying why
 * rather than drawn and refused (P82a). An audience the API would not count
 * (`null`) stays sendable: the send is what decides.
 *
 * ## The lengths are the configured ones
 *
 * `maxLength` comes from `GET /broadcasts/rules`, never from the wire
 * ceilings in contracts: a form built from 300 would let somebody type a title
 * the 120-character rule refuses (P83d's trap).
 *
 * ## One idempotency key per message
 *
 * `POST /broadcasts` requires an `Idempotency-Key`. It is minted when the
 * organizer presses Send and reused on a retry of **the same message** — a
 * dropped connection must not send it twice — and replaced when the audience
 * or the copy changes, because the API answers a reused key with a different
 * body as a conflict (P56's rule: the key belongs to the decision).
 *
 * ## A refusal keeps what was typed
 *
 * The throttle's answer is "try again later", so the words must still be there
 * when it says so. React 19 resets a `<form action>` once its action settles,
 * which emptied the title on WebKit (run 40461496668; TASK-199c), so the form
 * dispatches from `onSubmit` in a transition; `action` stays for a browser with
 * no JavaScript.
 */

import { startTransition, useActionState, useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import {
  broadcastWait,
  broadcastWaitUnits,
  type BroadcastAudienceKind,
  type BroadcastRules,
} from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { sendEventBroadcast } from '@/actions/broadcast.actions';
import { CsrfField, errorFor } from '@/components/forms/form-parts';
import { BROADCAST_FIELDS, type PickablePerson } from '@/lib/broadcast-view';

type RuleAudience = Exclude<BroadcastAudienceKind, 'custom'>;

export interface AudienceChoice {
  readonly kind: RuleAudience;
  /** The API's count when the page rendered; `null` when it would not count. */
  readonly count: number | null;
}

export function BroadcastComposer({
  csrf,
  eventId,
  rules,
  audiences,
  people,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly rules: BroadcastRules;
  readonly audiences: readonly AudienceChoice[];
  readonly people: readonly PickablePerson[];
}): React.JSX.Element {
  const t = useTranslations('broadcasts.composer');
  const [audience, setAudience] = useState<BroadcastAudienceKind>(audiences[0]?.kind ?? 'custom');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const key = useRef<{ readonly fingerprint: string; readonly value: string } | null>(null);

  const [result, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    async (previous, form) => {
      const fingerprint = JSON.stringify([
        audience,
        [...picked].toSorted(),
        title.trim(),
        body.trim(),
      ]);
      if (key.current?.fingerprint !== fingerprint) {
        key.current = { fingerprint, value: crypto.randomUUID() };
      }
      form.set(BROADCAST_FIELDS.idempotencyKey, key.current.value);
      return sendEventBroadcast(previous, form);
    },
    IDLE,
  );

  const count =
    audience === 'custom'
      ? picked.size
      : (audiences.find((choice) => choice.kind === audience)?.count ?? null);
  const empty = count === 0;
  const titleId = useId();
  const submit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => action(data));
  };
  const bodyId = useId();
  const bodyError = errorFor(result, 'body');

  return (
    <form
      action={action}
      onSubmit={submit}
      className="flex flex-col gap-5"
      data-testid="broadcast-composer"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name={BROADCAST_FIELDS.subjectId} value={eventId} />

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t('audienceLegend')}</legend>
        {audiences.map((choice) => (
          <label key={choice.kind} className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name={BROADCAST_FIELDS.audience}
              value={choice.kind}
              checked={audience === choice.kind}
              onChange={() => setAudience(choice.kind)}
              data-testid={`broadcast-audience-${choice.kind}`}
            />
            <span>{t(`audience.${choice.kind}`)}</span>
            <span className="text-foreground-muted" data-testid={`broadcast-count-${choice.kind}`}>
              {choice.count === null ? t('countUnknown') : t('people', { n: choice.count })}
            </span>
          </label>
        ))}
        <label className="flex items-center gap-2 text-sm">
          <input
            type="radio"
            name={BROADCAST_FIELDS.audience}
            value="custom"
            checked={audience === 'custom'}
            onChange={() => setAudience('custom')}
            data-testid="broadcast-audience-custom"
          />
          <span>{t('audience.custom')}</span>
          <span className="text-foreground-muted" data-testid="broadcast-count-custom">
            {t('picked', { n: picked.size })}
          </span>
        </label>
      </fieldset>

      {audience === 'custom' ? (
        <CustomPicker
          people={people}
          picked={picked}
          onChange={setPicked}
          error={errorFor(result, 'audience.userIds')}
        />
      ) : null}

      <Input
        id={titleId}
        name={BROADCAST_FIELDS.title}
        label={t('title')}
        hint={t('lengthHint', { max: rules.titleMaxLength })}
        maxLength={rules.titleMaxLength}
        required
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        error={errorFor(result, 'title')}
        data-testid="broadcast-title"
      />

      <div className="flex flex-col gap-1.5">
        <label htmlFor={bodyId} className="text-sm font-medium">
          {t('body')}
        </label>
        <textarea
          id={bodyId}
          name={BROADCAST_FIELDS.body}
          required
          rows={6}
          maxLength={rules.bodyMaxLength}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          aria-invalid={bodyError === undefined ? undefined : true}
          aria-describedby={`${bodyId}-hint`}
          className="rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="broadcast-body"
        />
        <p id={`${bodyId}-hint`} className="text-xs text-foreground-muted">
          {bodyError ?? t('bodyHint', { used: body.length, max: rules.bodyMaxLength })}
        </p>
      </div>

      <p className="text-xs text-foreground-muted" data-testid="broadcast-limits">
        {t('limits', {
          subjectMax: rules.subjectLimit.max,
          subjectHours: rules.subjectLimit.windowHours,
          senderMax: rules.senderLimit.max,
          senderHours: rules.senderLimit.windowHours,
        })}
      </p>
      <p className="text-xs text-foreground-muted">{t('delivery')}</p>

      <Refusal result={result} />

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" loading={pending} disabled={empty} data-testid="broadcast-send">
          {pending ? t('sending') : t('send')}
        </Button>
        {empty ? (
          <span className="text-sm text-foreground-muted" data-testid="broadcast-empty">
            {audience === 'custom' ? t('pickSomebody') : t('emptyAudience')}
          </span>
        ) : null}
      </div>
    </form>
  );
}

function CustomPicker({
  people,
  picked,
  onChange,
  error,
}: {
  readonly people: readonly PickablePerson[];
  readonly picked: ReadonlySet<string>;
  readonly onChange: (next: ReadonlySet<string>) => void;
  readonly error: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('broadcasts.composer');
  if (people.length === 0) {
    return (
      <p className="text-sm text-foreground-muted" data-testid="broadcast-nobody-to-pick">
        {t('nobodyToPick')}
      </p>
    );
  }
  return (
    <fieldset
      className="flex max-h-72 flex-col gap-1 overflow-y-auto rounded-md border border-border p-3"
      data-testid="broadcast-picker"
    >
      <legend className="px-1 text-sm font-medium">{t('pickLegend')}</legend>
      {people.map((person) => (
        <label key={person.userId} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name={BROADCAST_FIELDS.userIds}
            value={person.userId}
            checked={picked.has(person.userId)}
            onChange={(event) => {
              const next = new Set(picked);
              if (event.target.checked) next.add(person.userId);
              else next.delete(person.userId);
              onChange(next);
            }}
          />
          <span>{person.displayName ?? t('unnamed')}</span>
          <span className="text-xs text-foreground-muted">{t(`list.${person.list}`)}</span>
        </label>
      ))}
      {error === undefined ? null : (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/**
 * A refusal the organizer can act on. The throttle is worded as a wait —
 * hours and minutes from now, each unit only when it is not zero, never a clock time the server would have to
 * guess the zone of — and names which of the two limits it was.
 */
function Refusal({
  result,
}: {
  readonly result: ActionResult<never> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('broadcasts.composer');
  if (result === undefined || result.ok) return null;
  // Field errors are drawn on their controls; the form-level line is for the rest.
  // (`invalid` from the API, `validation_failed` from this app's own parse.)
  if (result.fieldErrors.length > 0) {
    return (
      <p role="alert" className="text-sm text-danger" data-testid="broadcast-refusal">
        {t('checkFields')}
      </p>
    );
  }

  let message = result.message;
  const details = result.details;
  if (result.code === 'throttled' && details?.['resetsAt'] !== undefined) {
    const wait = broadcastWait(new Date(details['resetsAt']), new Date());
    message = t(details['scope'] === 'sender' ? 'throttledSender' : 'throttledSubject', {
      max: Number(details['max']),
      hours: Number(details['windowHours']),
      wait: t(`wait.${broadcastWaitUnits(wait)}`, { hours: wait.hours, minutes: wait.minutes }),
    });
  } else if (result.code === 'flag') {
    message = t('switchedOff');
  } else if (result.code === 'empty_audience') {
    message = t('emptyAudience');
  } else if (result.code === 'not_permitted') {
    message = t('notPermitted');
  }

  return (
    <p
      role="alert"
      className="rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm text-foreground"
      data-testid="broadcast-refusal"
    >
      {message}
    </p>
  );
}
