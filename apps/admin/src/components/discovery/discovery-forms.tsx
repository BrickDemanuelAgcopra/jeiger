'use client';

/**
 * Discovery's forms (P95 · TASK-095): reindex/rebuild, and a featured slot.
 *
 * Reindex and rebuild are **two buttons on one form**, because they take the
 * same body and differ in cost: the pressed button travels as `mode`, and the
 * rebuild button says what it does, since choosing it by accident rebuilds
 * every index on the cluster.
 *
 * The slot form dispatches from `onSubmit` in a transition (P88e): a refusal
 * — a slot that ends before it starts, an unknown entity — must not reset what
 * the editor typed.
 */

import { useActionState, useState, useTransition } from 'react';
import { SEARCH_ENTITY_TYPES, type SearchFeaturedSlot } from '@jeiger/contracts';
import { Button, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  reindexAction,
  retireFeaturedSlotAction,
  saveFeaturedSlotAction,
} from '@/actions/discovery.actions';
import { FormMessage } from '@/components/form-message';
import { utcInputValue } from '@/lib/monetization-consoles';

function fieldError(state: ActionResult<unknown> | undefined, path: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === path)?.message;
}

export function ReindexForm({
  csrfField,
}: {
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState(reindexAction, IDLE);
  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">Indexes (none ticked means every index)</legend>
        <div className="flex flex-wrap gap-4">
          {SEARCH_ENTITY_TYPES.map((type) => (
            <label key={type} className="flex items-center gap-1.5 text-sm">
              <input type="checkbox" name="indexes" value={type} />
              <span className="font-mono">{type}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <Input
        name="reason"
        label="Reason"
        required
        maxLength={500}
        hint="Recorded in the audit log."
        error={fieldError(state, 'reason')}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="mode" value="reindex" size="sm" loading={pending}>
          Reindex
        </Button>
        <Button type="submit" name="mode" value="rebuild" size="sm" variant="secondary">
          Rebuild (new index, alias swap)
        </Button>
      </div>
      {state !== undefined && state.ok ? (
        <output className="block text-sm text-success">
          {`Queued job ${state.data.jobId} for ${state.data.indexes.join(', ')}.`}
        </output>
      ) : (
        <FormMessage state={state} />
      )}
    </form>
  );
}

const ENTITY_OPTIONS = SEARCH_ENTITY_TYPES.map((value) => ({ value, label: value }));

/** Create a slot, or edit one when `slot` is given. */
export function FeaturedSlotForm({
  csrfField,
  slot,
}: {
  readonly csrfField: React.ReactNode;
  readonly slot?: SearchFeaturedSlot;
}): React.JSX.Element {
  const [state, dispatch, pending] = useActionState(saveFeaturedSlotAction, IDLE);
  const [, startTransition] = useTransition();
  const [fields, setFields] = useState(() => ({
    entityType: slot?.entityType ?? ('business' as string),
    entityId: slot?.entityId ?? '',
    query: slot?.query ?? '',
    categoryId: slot?.categoryId ?? '',
    locationId: slot?.locationId ?? '',
    position: String(slot?.position ?? 0),
    startsAt: slot?.startsAt == null ? '' : utcInputValue(new Date(slot.startsAt)),
    endsAt: slot?.endsAt == null ? '' : utcInputValue(new Date(slot.endsAt)),
    note: slot?.note ?? '',
  }));
  const set =
    (name: keyof typeof fields) =>
    (event: React.ChangeEvent<HTMLInputElement>): void => {
      setFields((current) => ({ ...current, [name]: event.target.value }));
    };
  const prefix = slot === undefined ? 'new' : slot.id;

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => {
          dispatch(data);
        });
      }}
      className="grid gap-3 sm:grid-cols-3"
    >
      {csrfField}
      {slot === undefined ? null : <input type="hidden" name="slotId" value={slot.id} />}
      <Select
        id={`${prefix}-entityType`}
        name="entityType"
        label="Type"
        value={fields.entityType}
        onChange={(value) => {
          setFields((current) => ({ ...current, entityType: value }));
        }}
        options={ENTITY_OPTIONS}
        hint={fieldError(state, 'entityType')}
      />
      <Input
        id={`${prefix}-entityId`}
        name="entityId"
        label="Pinned id"
        mono
        required
        value={fields.entityId}
        onChange={set('entityId')}
        error={fieldError(state, 'entityId')}
      />
      <Input
        id={`${prefix}-position`}
        name="position"
        label="Position"
        type="number"
        min={0}
        value={fields.position}
        onChange={set('position')}
        hint="Lower is higher on the page."
        error={fieldError(state, 'position')}
      />
      <Input
        id={`${prefix}-query`}
        name="query"
        label="Only for the query"
        value={fields.query}
        onChange={set('query')}
        hint="Empty: every query."
        error={fieldError(state, 'query')}
      />
      <Input
        id={`${prefix}-categoryId`}
        name="categoryId"
        label="Only in category"
        mono
        value={fields.categoryId}
        onChange={set('categoryId')}
        hint="Empty: any category."
        error={fieldError(state, 'categoryId')}
      />
      <Input
        id={`${prefix}-locationId`}
        name="locationId"
        label="Only in place"
        mono
        value={fields.locationId}
        onChange={set('locationId')}
        hint="Empty: anywhere."
        error={fieldError(state, 'locationId')}
      />
      <Input
        id={`${prefix}-startsAt`}
        name="startsAt"
        label="Starts (UTC)"
        type="datetime-local"
        value={fields.startsAt}
        onChange={set('startsAt')}
        error={fieldError(state, 'startsAt')}
      />
      <Input
        id={`${prefix}-endsAt`}
        name="endsAt"
        label="Ends (UTC)"
        type="datetime-local"
        value={fields.endsAt}
        onChange={set('endsAt')}
        error={fieldError(state, 'endsAt')}
      />
      <Input
        id={`${prefix}-note`}
        name="note"
        label="Why it is pinned"
        required
        maxLength={500}
        value={fields.note}
        onChange={set('note')}
        error={fieldError(state, 'note')}
      />
      <div className="flex items-end gap-3 sm:col-span-3">
        <Button type="submit" size="sm" loading={pending}>
          {slot === undefined ? 'Pin' : 'Save slot'}
        </Button>
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export function RetireSlotForm({
  csrfField,
  slotId,
}: {
  readonly csrfField: React.ReactNode;
  readonly slotId: string;
}): React.JSX.Element {
  const [state, action, pending] = useActionState(retireFeaturedSlotAction, IDLE);
  return (
    <form action={action} className="flex items-center gap-2">
      {csrfField}
      <input type="hidden" name="slotId" value={slotId} />
      <Button type="submit" size="sm" variant="ghost" loading={pending}>
        Retire
      </Button>
      <FormMessage state={state} />
    </form>
  );
}
