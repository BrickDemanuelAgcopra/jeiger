'use client';

/**
 * Creating and editing a venue type (TASK-240, PRD TAX-5, q1347).
 *
 * The scalar boxes are plain uncontrolled inputs; each field list is rows of
 * boxes held in state and posted whole as one hidden JSON field
 * (`lib/venue-types.ts` reads it). The form dispatches from `onSubmit` in a
 * transition, so a refusal keeps every row and box as typed instead of
 * React's post-action reset; success redirects (the action), so nothing here
 * has to clear itself.
 *
 * A row's errors are every refusal whose path starts with that row's index
 * (`facilityFields.2.options`), drawn under the row; anything that names no
 * row is listed above the buttons, so no refusal is lost.
 */

import { startTransition, useActionState, useId, useState } from 'react';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';
import {
  TAXONOMY_STATUSES,
  VENUE_FIELD_TYPES,
  VENUE_FIELDS_MAX,
  VENUE_TYPE_KINDS,
  type Category,
  type FieldError,
  type VenueFieldType,
  type VenueType,
} from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { createVenueTypeAction, updateVenueTypeAction } from '@/actions/taxonomy.actions';
import { FormMessage } from '@/components/form-message';
import { TextareaField } from '@/components/textarea-field';
import {
  draftOfField,
  emptyFieldDraft,
  rowErrors,
  VENUE_FIELD_LISTS,
  VENUE_FIELD_TYPE_LABELS,
  type VenueFieldDraft,
  type VenueFieldListName,
} from '@/lib/venue-types';

const LIST_COPY: Readonly<Record<VenueFieldListName, { title: string; hint: string }>> = {
  facilityFields: {
    title: 'Facility fields',
    hint: 'What a venue states once about its facility on its dashboard — the surface, the lights, paddle rental.',
  },
  eventFields: {
    title: 'Event fields',
    hint: 'What an organizer chooses for one event in the Create Event form — singles or doubles, how many courts, a layout.',
  },
};

interface Row {
  readonly id: number;
  readonly draft: VenueFieldDraft;
}

export function VenueTypeForm({
  venueType,
  categories,
  csrfField,
}: {
  /** The stored type to edit; absent for a new one. */
  readonly venueType?: VenueType;
  /** Business categories, for the categories picker. */
  readonly categories: readonly Category[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const editing = venueType !== undefined;
  const [state, dispatch, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    editing ? updateVenueTypeAction : createVenueTypeAction,
    undefined,
  );
  const formId = useId();
  const errors: readonly FieldError[] = state === undefined || state.ok ? [] : state.fieldErrors;
  const errorOf = (path: string): string | undefined =>
    errors.find((error) => error.path === path || error.path.startsWith(`${path}.`))?.message;

  const onSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => dispatch(data));
  };

  const listed = new Set<string>(VENUE_FIELD_LISTS);
  const scalar = new Set([
    'key',
    'kind',
    'name',
    'description',
    'unitNoun',
    'status',
    'position',
    'categoryIds',
  ]);
  const elsewhere = errors.filter(
    (error) =>
      !scalar.has(error.path.split('.')[0] ?? '') && !listed.has(error.path.split('.')[0] ?? ''),
  );
  const selected = new Set(venueType?.categoryIds ?? []);

  return (
    <form action={dispatch} onSubmit={onSubmit} className="space-y-6">
      {csrfField}
      {editing ? <input type="hidden" name="id" value={venueType.id} /> : null}

      <div className="grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {editing ? (
          <div className="grid gap-1.5">
            <span className="type-caption text-foreground-muted">Key</span>
            <span className="font-mono text-sm">{venueType.key}</span>
            <span className="type-caption text-foreground-subtle">
              Fixed once created: a new key is a new type.
            </span>
          </div>
        ) : (
          <Input
            name="key"
            label="Key"
            required
            mono
            hint="Lower-case and hyphenated, e.g. pickleball-court. Fixed once created."
            error={errorOf('key')}
          />
        )}
        <Select
          name="kind"
          label="Kind"
          defaultValue={venueType?.kind ?? 'sport'}
          options={VENUE_TYPE_KINDS.map((value) => ({ value, label: value }))}
          hint="Sports facilities and hospitality spaces are listed apart."
        />
        <Input
          name="name"
          label="Name"
          required
          defaultValue={venueType?.name ?? ''}
          error={errorOf('name')}
        />
        <Input
          name="unitNoun"
          label="Unit noun"
          required
          defaultValue={venueType?.unitNoun ?? ''}
          hint="What one bookable unit is called: court, table, room."
          error={errorOf('unitNoun')}
        />
        <Select
          name="status"
          label="Status"
          defaultValue={venueType?.status ?? 'active'}
          options={TAXONOMY_STATUSES.map((value) => ({ value, label: value }))}
          hint="A disabled type is offered to nobody; answers already given are kept."
        />
        <Input
          name="position"
          label="Position"
          type="number"
          min={0}
          inputMode="numeric"
          defaultValue={venueType?.position ?? ''}
          hint="Lower first in every list."
          error={errorOf('position')}
        />
      </div>

      <TextareaField
        id={`${formId}-description`}
        name="description"
        label="Description"
        rows={2}
        maxLength={500}
        defaultValue={venueType?.description ?? ''}
        error={errorOf('description')}
      />

      <fieldset className="space-y-2">
        <legend className="type-label">Categories</legend>
        <p className="type-caption text-foreground-subtle">
          A business filed under one of these (or beneath one) may offer this type. None ticked
          means every venue may.
        </p>
        <div className="grid max-h-72 gap-2 overflow-y-auto rounded-card border border-border p-3 sm:grid-cols-2 lg:grid-cols-3">
          {categories.map((category) => (
            <Checkbox
              key={category.id}
              name="categoryIds"
              value={category.id}
              label={category.status === 'active' ? category.name : `${category.name} (disabled)`}
              defaultChecked={selected.has(category.id)}
            />
          ))}
        </div>
        {errorOf('categoryIds') === undefined ? null : (
          <p role="alert" className="type-caption text-danger">
            {errorOf('categoryIds')}
          </p>
        )}
      </fieldset>

      {VENUE_FIELD_LISTS.map((list) => (
        <FieldListEditor
          key={list}
          list={list}
          initial={(list === 'facilityFields'
            ? (venueType?.facilityFields ?? [])
            : (venueType?.eventFields ?? [])
          ).map(draftOfField)}
          errors={errors}
        />
      ))}

      {elsewhere.length === 0 ? null : (
        <ul className="space-y-1 text-sm text-danger" role="alert">
          {elsewhere.map((error) => (
            <li key={`${error.path}-${error.code}`}>
              {error.path === '' ? error.message : `${error.path}: ${error.message}`}
            </li>
          ))}
        </ul>
      )}

      <FormMessage state={state} />
      <Button type="submit" loading={pending}>
        {editing ? 'Save venue type' : 'Create venue type'}
      </Button>
    </form>
  );
}

/**
 * One field list: rows of boxes with add, remove and move, posted as the
 * hidden JSON field named after the list.
 */
function FieldListEditor({
  list,
  initial,
  errors,
}: {
  readonly list: VenueFieldListName;
  readonly initial: readonly VenueFieldDraft[];
  readonly errors: readonly FieldError[];
}): React.JSX.Element {
  const baseId = useId();
  const [rows, setRows] = useState<readonly Row[]>(() =>
    initial.map((draft, index) => ({ id: index, draft })),
  );
  const [nextId, setNextId] = useState(initial.length);
  const copy = LIST_COPY[list];
  const listErrors = errors.filter((error) => error.path === list);

  const update = (id: number, patch: Partial<VenueFieldDraft>): void => {
    setRows((previous) =>
      previous.map((row) => (row.id === id ? { id, draft: { ...row.draft, ...patch } } : row)),
    );
  };
  const move = (index: number, by: -1 | 1): void => {
    setRows((previous) => {
      const target = index + by;
      if (target < 0 || target >= previous.length) return previous;
      const next = [...previous];
      const [row] = next.splice(index, 1);
      if (row !== undefined) next.splice(target, 0, row);
      return next;
    });
  };
  const remove = (id: number): void => {
    setRows((previous) => previous.filter((row) => row.id !== id));
  };
  const add = (): void => {
    setRows((previous) => [...previous, { id: nextId, draft: emptyFieldDraft() }]);
    setNextId((value) => value + 1);
  };

  return (
    <fieldset className="space-y-3">
      <legend className="type-label">{copy.title}</legend>
      <p className="type-caption text-foreground-subtle">{copy.hint}</p>
      <input type="hidden" name={list} value={JSON.stringify(rows.map((row) => row.draft))} />

      {rows.length === 0 ? (
        <p className="text-sm text-foreground-muted">No fields — nothing is asked.</p>
      ) : null}

      {rows.map((row, index) => {
        const draft = row.draft;
        const own = rowErrors(errors, list, index);
        const boxError = (box: string): string | undefined =>
          own.find((error) => error.path === `${list}.${index}.${box}`)?.message;
        const rowLevel = own.filter(
          (error) =>
            !['key', 'label', 'help', 'type', 'options', 'min', 'max', 'unit', 'maxLength'].some(
              (box) => error.path === `${list}.${index}.${box}`,
            ),
        );
        const select = draft.type === 'single_select' || draft.type === 'multi_select';
        const rowName = `${copy.title} ${index + 1}${draft.label.trim() === '' ? '' : ` (${draft.label.trim()})`}`;
        const optionsId = `${baseId}-${row.id}-options`;
        const optionsError = boxError('options');

        return (
          <fieldset
            key={row.id}
            className="space-y-3 rounded-card border border-border p-3"
            aria-label={rowName}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium">{rowName}</span>
              <div className="flex gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                  aria-label={`Move ${rowName} up`}
                >
                  Up
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={index === rows.length - 1}
                  onClick={() => move(index, 1)}
                  aria-label={`Move ${rowName} down`}
                >
                  Down
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => remove(row.id)}
                  aria-label={`Remove ${rowName}`}
                >
                  Remove
                </Button>
              </div>
            </div>

            <div className="grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Input
                label="Key"
                mono
                value={draft.key}
                onChange={(event) => update(row.id, { key: event.target.value })}
                hint="snake_case, e.g. players_per_side"
                error={boxError('key')}
              />
              <Input
                label="Label"
                value={draft.label}
                onChange={(event) => update(row.id, { label: event.target.value })}
                error={boxError('label')}
              />
              <Select
                label="Type"
                value={draft.type}
                onChange={(value) => update(row.id, { type: value as VenueFieldType })}
                options={VENUE_FIELD_TYPES.map((value) => ({
                  value,
                  label: VENUE_FIELD_TYPE_LABELS[value],
                }))}
              />
              <Checkbox
                label="Required"
                checked={draft.required}
                onCheckedChange={(value) => update(row.id, { required: value === true })}
                containerClassName="pt-6"
              />
              <Input
                label="Help"
                value={draft.help}
                onChange={(event) => update(row.id, { help: event.target.value })}
                containerClassName="sm:col-span-2"
                error={boxError('help')}
              />

              {draft.type === 'number' ? (
                <>
                  <Input
                    label="Minimum"
                    inputMode="numeric"
                    value={draft.min}
                    onChange={(event) => update(row.id, { min: event.target.value })}
                    error={boxError('min')}
                  />
                  <Input
                    label="Maximum"
                    inputMode="numeric"
                    value={draft.max}
                    onChange={(event) => update(row.id, { max: event.target.value })}
                    error={boxError('max')}
                  />
                  <Input
                    label="Unit"
                    value={draft.unit}
                    onChange={(event) => update(row.id, { unit: event.target.value })}
                    hint="m, players, guests"
                    error={boxError('unit')}
                  />
                </>
              ) : null}

              {draft.type === 'text' ? (
                <Input
                  label="Maximum length"
                  inputMode="numeric"
                  value={draft.maxLength}
                  onChange={(event) => update(row.id, { maxLength: event.target.value })}
                  hint="Characters; 500 when empty."
                  error={boxError('maxLength')}
                />
              ) : null}
            </div>

            {select ? (
              <div className="grid gap-1.5">
                <label htmlFor={optionsId} className="type-caption text-foreground-muted">
                  Options
                </label>
                <textarea
                  id={optionsId}
                  rows={4}
                  value={draft.options}
                  onChange={(event) => update(row.id, { options: event.target.value })}
                  aria-invalid={optionsError === undefined ? undefined : true}
                  aria-describedby={`${optionsId}-hint`}
                  className={`w-full rounded-card border bg-surface p-2 font-mono text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    optionsError === undefined ? 'border-border' : 'border-danger'
                  }`}
                />
                <span id={`${optionsId}-hint`} className="type-caption text-foreground-subtle">
                  One per line, key|label — e.g. doubles|Doubles. At least two.
                </span>
                {optionsError === undefined ? null : (
                  <span role="alert" className="type-caption text-danger">
                    {optionsError}
                  </span>
                )}
              </div>
            ) : null}

            {rowLevel.length === 0 ? null : (
              <ul role="alert" className="space-y-0.5 text-sm text-danger">
                {rowLevel.map((error) => (
                  <li key={`${error.path}-${error.code}`}>{error.message}</li>
                ))}
              </ul>
            )}
          </fieldset>
        );
      })}

      {listErrors.length === 0 ? null : (
        <p role="alert" className="type-caption text-danger">
          {listErrors.map((error) => error.message).join(' ')}
        </p>
      )}

      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={rows.length >= VENUE_FIELDS_MAX}
        onClick={add}
      >
        {`Add a ${list === 'facilityFields' ? 'facility' : 'event'} field`}
      </Button>
    </fieldset>
  );
}
