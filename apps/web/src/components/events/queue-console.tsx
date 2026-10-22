'use client';

/**
 * The organizer's queue (`RSVP-2`; P86c · TASK-086c; feature map §14 row 2,
 * Business/Organizer column "Reorder/promote"; ADR-103).
 *
 * The line is drawn in the order the API sent, which is `eventWaitlistLine`'s —
 * an override first, then the effective join instant, then the id. This screen
 * **does not sort**: a second ordering here could disagree with the one that
 * decides who is offered the next freed place, and then "who is next" would
 * depend on where it was asked.
 *
 * Each row's three controls come from `eventWaitlistOrganizerActions`, derived
 * from the same transition table the service asks under its row lock — so an
 * entry that has already left the queue draws nothing rather than a button
 * that 409s (the P81b rule; and P86a found exactly this bug in the API,
 * where `offer` and `reorder` never consulted the table at all).
 *
 * ## The weighting is explained, not editable
 *
 * `priorityBonusMinutes` is `rsvp.waitlist_priority_bonus_minutes`, a config
 * row, and it ships at **0** — out of the box the queue is first come, first
 * served. The panel states the number in force so the order it drew is
 * accountable, and names the console that owns it rather than offering an
 * editor for somebody else's rule (the P54 rule).
 */

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Badge, Button, Input } from '@jeiger/ui';
import {
  eventWaitlistOrganizerActions,
  type EventWaitlistLine,
  type OrganizerWaitlistEntry,
} from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import type { ActionResult } from '@/actions/action-result';
import {
  moveWaitlistEntry,
  offerWaitlistPlace,
  removeWaitlistEntry,
} from '@/actions/attendance.actions';
import { EventFields } from '@/components/events/event-fields';
import { FormError } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { WAITLIST_REFUSALS } from '@/lib/attendance-view';
import { isKnownRefusal } from '@/lib/refusal-copy';

export function QueueConsole({
  csrf,
  eventId,
  line,
  locale,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly line: EventWaitlistLine;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('events.queue');

  return (
    <div className="flex flex-col gap-6">
      <dl
        className={glassPanel('grid grid-cols-2 gap-2 p-4 sm:grid-cols-4')}
        data-testid="queue-counts"
      >
        <Figure label={t('waiting')} value={line.waitingCount} testId="count-waiting" />
        <Figure label={t('offered')} value={line.offeredCount} testId="count-offered" />
        <div className="rounded-md border border-border p-3">
          <dt className="text-xs text-foreground-muted">{t('open')}</dt>
          <dd className="text-sm" data-testid="queue-open">
            {line.open ? t('openYes') : t('openNo')}
          </dd>
        </div>
        <div className="rounded-md border border-border p-3">
          <dt className="text-xs text-foreground-muted">{t('claimWindow')}</dt>
          <dd className="text-sm tabular-nums">{t('minutes', { n: line.claimWindowMinutes })}</dd>
        </div>
      </dl>

      {line.entries.length === 0 ? (
        <p className="text-sm text-foreground-muted" data-testid="queue-empty">
          {t('empty')}
        </p>
      ) : (
        <ol className="flex flex-col gap-3">
          {line.entries.map((entry, index) => (
            <EntryRow
              key={entry.id}
              csrf={csrf}
              eventId={eventId}
              entry={entry}
              place={index + 1}
              locale={locale}
            />
          ))}
        </ol>
      )}

      <p className="type-body-sm text-foreground-muted" data-testid="queue-weighting">
        {line.priorityBonusMinutes === 0
          ? t('weightingOff')
          : t('weightingOn', { n: line.priorityBonusMinutes })}
      </p>
    </div>
  );
}

function Figure({
  label,
  value,
  testId,
}: {
  readonly label: string;
  readonly value: number;
  readonly testId: string;
}): React.JSX.Element {
  return (
    <div className="rounded-md border border-border p-3">
      <dt className="text-xs text-foreground-muted">{label}</dt>
      <dd className="type-h3 tabular-nums" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

function EntryRow({
  csrf,
  eventId,
  entry,
  place,
  locale,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly entry: OrganizerWaitlistEntry;
  readonly place: number;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('events.queue');
  const actions = eventWaitlistOrganizerActions(entry.status);

  return (
    <li className={glassPanel('flex flex-col gap-3 p-4')} data-testid="queue-row">
      <div className="flex flex-wrap items-center gap-2">
        <span className="type-h3 tabular-nums" data-testid="queue-place">
          {place}
        </span>
        <span className="flex-1 font-medium">{entry.displayName ?? t('someone')}</span>
        {entry.guests > 0 ? (
          <span className="text-sm text-foreground-muted">
            {t('plusGuests', { n: entry.guests })}
          </span>
        ) : null}
        {entry.priority ? <Badge size="sm">{t('priority')}</Badge> : null}
        <Badge size="sm" data-testid="queue-status">
          {t(`status.${entry.status}`)}
        </Badge>
      </div>

      <p className="text-xs text-foreground-muted">
        {t('joined', {
          when: new Intl.DateTimeFormat(locale, {
            dateStyle: 'medium',
            timeStyle: 'short',
          }).format(new Date(entry.joinedAt)),
        })}
        {entry.claimExpiresAt === null
          ? ''
          : ` · ${t('claimUntil', {
              when: new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(
                new Date(entry.claimExpiresAt),
              ),
            })}`}
      </p>

      <div className="flex flex-wrap items-end gap-3">
        {actions.canOffer ? (
          <EntryForm
            csrf={csrf}
            eventId={eventId}
            entryId={entry.id}
            action={offerWaitlistPlace}
            label={t('offer')}
            testId="queue-offer"
          />
        ) : null}
        {actions.canReorder ? (
          <MoveForm
            csrf={csrf}
            eventId={eventId}
            entryId={entry.id}
            current={entry.positionOverride}
          />
        ) : null}
        {actions.canRemove ? (
          <EntryForm
            csrf={csrf}
            eventId={eventId}
            entryId={entry.id}
            action={removeWaitlistEntry}
            label={t('remove')}
            testId="queue-remove"
            variant="ghost"
          />
        ) : null}
      </div>
    </li>
  );
}

type EntryAction = (
  previous: ActionResult<null> | undefined,
  form: FormData,
) => Promise<ActionResult<null>>;

function EntryForm({
  csrf,
  eventId,
  entryId,
  action,
  label,
  testId,
  variant,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly entryId: string;
  readonly action: EntryAction;
  readonly label: string;
  readonly testId: string;
  readonly variant?: 'ghost';
}): React.JSX.Element {
  const router = useRouter();
  const [result, formAction, pending] = useActionState(action, undefined);

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  return (
    <form action={formAction}>
      <EventFields csrf={csrf} eventId={eventId} />
      <input type="hidden" name="entryId" value={entryId} />
      <Button
        type="submit"
        size="sm"
        {...(variant === undefined ? {} : { variant })}
        loading={pending}
        data-testid={testId}
      >
        {label}
      </Button>
      <Refusal result={result} />
    </form>
  );
}

/** An empty box clears the override and puts the entry back where it joined. */
function MoveForm({
  csrf,
  eventId,
  entryId,
  current,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly entryId: string;
  readonly current: number | null;
}): React.JSX.Element {
  const t = useTranslations('events.queue');
  const router = useRouter();
  const {
    result,
    pending,
    formProps: formActionForm,
  } = useKeptForm(moveWaitlistEntry, { resetOnSuccess: true });

  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);

  return (
    <form {...formActionForm} className="flex items-end gap-2">
      <EventFields csrf={csrf} eventId={eventId} />
      <input type="hidden" name="entryId" value={entryId} />
      <Input
        name="position"
        type="number"
        min={1}
        label={t('moveLabel')}
        hint={t('moveHint')}
        defaultValue={current ?? ''}
        containerClassName="max-w-32"
        data-testid="queue-position"
      />
      <Button
        type="submit"
        variant="secondary"
        size="sm"
        loading={pending}
        data-testid="queue-move"
      >
        {t('move')}
      </Button>
      <Refusal result={result} />
    </form>
  );
}

function Refusal<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('events.queue');
  if (result === undefined || result.ok) return null;
  if (!isKnownRefusal(WAITLIST_REFUSALS, result.code)) return <FormError result={result} />;
  return (
    <p role="alert" className="text-sm text-danger" data-testid="queue-refusal">
      {t(`refused.${result.code ?? ''}`)}
    </p>
  );
}
