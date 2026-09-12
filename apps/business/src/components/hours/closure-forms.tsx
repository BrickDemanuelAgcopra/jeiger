'use client';

/**
 * Dated overrides and the closure workflow (`BIZ-1`, feature map §7).
 *
 * ## A closure request changes nothing
 *
 * That is the whole content of §7's approve step, and the screen says so: a
 * request sits at "awaiting review" and the listing stays open. A dashboard
 * that greyed the shop out the moment somebody submitted the form would be
 * lying to its own owner about what their customers see.
 *
 * ## Asking to reopen does not reopen either
 *
 * `TASK-033` added §7's missing half. The closure stays in force — the hours
 * engine reads `approved` as "shut right now" — and the row shows that somebody
 * asked. `reopenRequestedAt` is what the button becomes once pressed.
 */

import { useActionState } from 'react';
import { useTranslations, useFormatter } from 'next-intl';
import { Button, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  removeSpecialHoursAction,
  requestClosureAction,
  requestReopenAction,
  saveSpecialHoursAction,
} from '@/actions/hours.actions';
import { FormMessage } from '@/components/form-message';
import { EmptyNotice } from '@/components/panel';
import type { ClosureView } from '@/lib/server/business';

export function SpecialHoursForm({
  businessId,
  csrfField,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('hours');
  const tApp = useTranslations('app');
  const [state, action, pending] = useActionState<
    ActionResult<{ saved: true }> | undefined,
    FormData
  >(saveSpecialHoursAction, IDLE);

  return (
    <form action={action} className="flex flex-wrap items-end gap-3">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <Input name="date" type="date" label={t('specialDate')} required />
      <Input name="opens" type="time" label={t('opens')} mono />
      <Input name="closes" type="time" label={t('closes')} mono />
      <Input name="label" label={t('specialAdd')} />
      {/*
       * A native checkbox rather than the design system's: this form has four
       * fields on one row and a Radix switch would be the only 20px-tall
       * control among four 40px ones. `parseWeeklyHours` reads `on`.
       */}
      <label className="flex items-center gap-2 pb-2 text-sm">
        <input type="checkbox" name="closed" />
        {t('closedAllDay')}
      </label>
      <Button type="submit" loading={pending}>
        {tApp('add')}
      </Button>
      <FormMessage state={state} success={tApp('saved')} />
    </form>
  );
}

export function SpecialHoursList({
  businessId,
  rows,
  csrfField,
}: {
  readonly businessId: string;
  readonly rows: readonly { date: string; closed: boolean; label: string | null }[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('hours');
  const tApp = useTranslations('app');

  if (rows.length === 0) return <EmptyNotice>{tApp('none')}</EmptyNotice>;

  return (
    <ul className="divide-y divide-border">
      {rows.map((row) => (
        <li key={row.date} className="flex items-center justify-between gap-3 py-2 text-sm">
          <span>
            <span className="font-mono">{row.date}</span>
            {row.closed ? ` — ${t('closedAllDay')}` : ''}
            {row.label === null ? '' : ` — ${row.label}`}
          </span>
          <form action={removeSpecialHoursAction}>
            {csrfField}
            <input type="hidden" name="businessId" value={businessId} />
            <input type="hidden" name="date" value={row.date} />
            <Button type="submit" size="sm" variant="ghost">
              {tApp('remove')}
            </Button>
          </form>
        </li>
      ))}
    </ul>
  );
}

export function ClosureRequestForm({
  businessId,
  csrfField,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('hours');
  const [state, action, pending] = useActionState<
    ActionResult<{ saved: true }> | undefined,
    FormData
  >(requestClosureAction, IDLE);

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <p className="text-sm text-foreground-muted">{t('closuresHint')}</p>
      <div className="flex flex-wrap items-end gap-3">
        <Select
          name="kind"
          label={t('closureKind')}
          defaultValue="temporary"
          options={[
            { value: 'temporary', label: t('closureTemporary') },
            { value: 'permanent', label: t('closurePermanent') },
          ]}
        />
        <Input name="startsOn" type="date" label={t('closureStarts')} required />
        {/*
         * Always rendered, and ignored by the action when the kind is
         * permanent — `RequestClosureDto` refuses an end date on a permanent
         * closure, so sending one would be a 400 on a field somebody filled in
         * because it was there.
         */}
        <Input name="endsOn" type="date" label={t('closureEnds')} />
        <Input name="reason" label={t('closureReason')} />
        <Button type="submit" loading={pending} variant="secondary">
          {t('closureRequest')}
        </Button>
      </div>
      <FormMessage state={state} success={t('closuresHint')} />
    </form>
  );
}

export function ClosureList({
  businessId,
  rows,
  csrfField,
}: {
  readonly businessId: string;
  readonly rows: readonly ClosureView[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('hours');
  const tApp = useTranslations('app');
  const format = useFormatter();

  if (rows.length === 0) return <EmptyNotice>{tApp('none')}</EmptyNotice>;

  return (
    <ul className="divide-y divide-border">
      {rows.map((row) => (
        <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
          <span>
            <span className="font-mono">
              {row.startsOn}
              {row.endsOn === null ? '' : ` → ${row.endsOn}`}
            </span>{' '}
            — {row.kind === 'permanent' ? t('closurePermanent') : t('closureTemporary')} —{' '}
            {row.status}
            {row.reopenRequestedAt === null || row.reopenRequestedAt === undefined ? null : (
              <>
                {' · '}
                <span className="text-foreground-muted">
                  {t('reopenRequested')}{' '}
                  {format.dateTime(new Date(row.reopenRequestedAt), 'short')}
                </span>
              </>
            )}
          </span>

          {/*
           * The button exists only on a closure that is actually in force and
           * has not already been asked about — the two conditions the API
           * refuses. Drawing it otherwise would be a button whose every press
           * is an error message.
           */}
          {row.status === 'approved' &&
          (row.reopenRequestedAt === null || row.reopenRequestedAt === undefined) ? (
            <ReopenButton businessId={businessId} closureId={row.id} csrfField={csrfField} />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function ReopenButton({
  businessId,
  closureId,
  csrfField,
}: {
  readonly businessId: string;
  readonly closureId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('hours');
  const [state, action, pending] = useActionState<
    ActionResult<{ saved: true }> | undefined,
    FormData
  >(requestReopenAction, IDLE);

  return (
    <form action={action} className="flex items-center gap-2">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="closureId" value={closureId} />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        {t('reopenRequest')}
      </Button>
      <FormMessage state={state} success={t('reopenRequested')} />
    </form>
  );
}
