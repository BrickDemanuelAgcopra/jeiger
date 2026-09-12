'use client';

/**
 * Editorial collection slots — pin and unpin (`COL-1`, feature map §40).
 *
 * ## Only a public collection may be pinned, and the form says so
 *
 * The API refuses an unlisted or private one, because pinning it would put a
 * link on a landing page that answers 404 to everybody who follows it. That is
 * a promise the editorial surface cannot keep, and it is better said next to
 * the field than discovered as a 400.
 *
 * ## A city slot names its city; the schema refuses one that does not
 *
 * `CollectionEditorialSlotCreateSchema` carries that refinement and so does the
 * database. Parsing here is what turns a constraint violation into a message
 * about the field somebody left blank.
 *
 * ## A window is optional and open-ended at both ends
 *
 * `startsAt`/`endsAt` are null for a slot that is simply on. A weekly slot has
 * both; a city feature usually has neither. The one rule is that it ends after
 * it starts.
 */

import { useActionState } from 'react';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import { COLLECTION_EDITORIAL_KINDS, type CollectionEditorialSlot } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  createEditorialSlotAction,
  deleteEditorialSlotAction,
  type EditorialWriteResult,
} from '@/actions/content.actions';
import { FormMessage } from '@/components/form-message';

export function EditorialSlotRow({
  slot,
  canEdit,
  csrfField,
}: {
  readonly slot: CollectionEditorialSlot;
  readonly canEdit: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<{ id: string }> | undefined,
    FormData
  >(deleteEditorialSlotAction, undefined);

  return (
    <article className="space-y-1 border-t border-border py-3">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h3 className="font-mono text-sm break-all">{slot.collectionId}</h3>
          <p className="text-xs text-foreground-muted">{slot.reason}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Badge mono size="sm" tone="uv">
            {slot.kind}
          </Badge>
          <Badge mono size="sm">{`position ${slot.position}`}</Badge>
          {slot.locationId === null ? (
            <Badge mono size="sm">
              global
            </Badge>
          ) : (
            <Badge mono size="sm">{`in ${slot.locationId}`}</Badge>
          )}
        </div>
      </header>

      <p className="font-mono text-xs text-foreground-subtle">
        {slot.startsAt === null && slot.endsAt === null
          ? 'no window — on until unpinned'
          : `${slot.startsAt ?? 'always'} → ${slot.endsAt ?? 'always'}`}
      </p>

      {canEdit ? (
        <form action={action} className="flex items-center gap-3 pt-1">
          {csrfField}
          <input type="hidden" name="slotId" value={slot.id} />
          <Button type="submit" size="sm" variant="ghost" loading={pending}>
            Unpin
          </Button>
          <FormMessage state={state} success="Unpinned." />
        </form>
      ) : null}
    </article>
  );
}

export function CreateEditorialSlotForm({
  csrfField,
}: {
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<EditorialWriteResult> | undefined,
    FormData
  >(createEditorialSlotAction, undefined);

  return (
    <form action={action} className="space-y-3">
      {csrfField}

      <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Select
          name="kind"
          label="Kind"
          options={COLLECTION_EDITORIAL_KINDS.map((value) => ({ value, label: value }))}
        />
        <Input
          name="collectionId"
          label="Collection id"
          required
          mono
          hint="Must be public — a private list would 404 for everybody who followed the link."
          error={fieldError(state, 'collectionId')}
        />
        <Input
          name="locationId"
          label="Location id"
          mono
          hint="Required for a city slot; empty is global."
          error={fieldError(state, 'locationId')}
        />
        <Input
          name="position"
          label="Position"
          type="number"
          min={0}
          mono
          defaultValue={0}
          error={fieldError(state, 'position')}
        />
        <Input
          name="reason"
          label="Reason"
          required
          containerClassName="lg:col-span-2"
          hint="Recorded in the audit log. An editorial decision with no reason is one nobody can review."
          error={fieldError(state, 'reason')}
        />
        <Input
          name="startsAt"
          label="Starts at"
          mono
          hint="ISO instant. Empty means immediately."
          error={fieldError(state, 'startsAt')}
        />
        <Input
          name="endsAt"
          label="Ends at"
          mono
          hint="ISO instant. Empty means until unpinned."
          error={fieldError(state, 'endsAt')}
        />
      </div>

      <Button type="submit" loading={pending}>
        Pin
      </Button>
      <FormMessage state={state} success="Pinned." />
    </form>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
