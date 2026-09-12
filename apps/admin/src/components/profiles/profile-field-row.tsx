'use client';

/**
 * One profile field: what it is, what it demands, and where (`PROF-3`).
 *
 * ## Key and type are shown and cannot be edited, on purpose
 *
 * `ProfileFieldUpdateSchema` has neither, because `profile_field_values` stores
 * an answer shaped by the field's type. They are rendered as plain text beside
 * the editable fields rather than omitted — an operator looking for "why can I
 * not change this" should find the answer on the screen rather than in a schema.
 *
 * ## The three region lists are one rule with three halves
 *
 * `hiddenIn` excludes, `visibleOnlyIn` is an allow-list, `requiredIn` makes
 * answering mandatory — `PROF-3`'s Canada rule for Opening Moves. They are
 * edited together because the contradiction the schema refuses (a country both
 * hidden and the only place shown) is only visible when all three are on screen.
 *
 * ## `sensitive` is derived and therefore not a control
 *
 * It comes from `SENSITIVE_PROFILE_FIELD_KEYS` in `@jeiger/contracts` — the key
 * decides, not a column — so it is a badge. A checkbox would imply an
 * administrator could make a field non-sensitive, which is the one thing that
 * list exists to prevent.
 */

import { useActionState } from 'react';
import { Badge, Button, Checkbox, Input, Select } from '@jeiger/ui';
import {
  PROFILE_FIELD_VISIBILITIES,
  TAXONOMY_STATUSES,
  type ProfileField,
} from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { updateProfileFieldAction, type ProfileFieldWriteResult } from '@/actions/profiles.actions';
import { FormMessage } from '@/components/form-message';

export function ProfileFieldRow({
  field,
  canEdit,
  csrfField,
}: {
  readonly field: ProfileField;
  readonly canEdit: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<ProfileFieldWriteResult> | undefined,
    FormData
  >(updateProfileFieldAction, undefined);

  return (
    <article className="space-y-2 border-t border-border py-3">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h3 className="text-sm font-medium">{field.label}</h3>
          <p className="font-mono text-xs text-foreground-subtle">
            {field.key} · {field.type}
            {field.unit === null ? '' : ` (${field.unit})`}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {field.required ? (
            <Badge mono size="sm" tone="warning">
              required
            </Badge>
          ) : null}
          {field.premium ? (
            <Badge mono size="sm" tone="uv">
              premium
            </Badge>
          ) : null}
          {field.sensitive ? (
            <Badge mono size="sm" tone="danger">
              sensitive
            </Badge>
          ) : null}
          {field.filterable ? (
            <Badge mono size="sm">
              filterable
            </Badge>
          ) : null}
          <Badge mono size="sm" tone={field.status === 'active' ? 'success' : 'neutral'}>
            {field.status}
          </Badge>
        </div>
      </header>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-xs">
        <dt className="text-foreground-muted">Options</dt>
        <dd className="font-mono">{describeOptions(field)}</dd>
        <dt className="text-foreground-muted">Limit</dt>
        <dd className="font-mono">
          {field.maxSelections === null
            ? 'no cap the platform states'
            : `${field.maxSelections} selection${field.maxSelections === 1 ? '' : 's'}`}
        </dd>
        <dt className="text-foreground-muted">Regions</dt>
        <dd className="font-mono">{describeRegions(field)}</dd>
      </dl>

      {canEdit ? (
        <details>
          <summary className="cursor-pointer text-xs text-foreground-muted">Edit</summary>

          <form action={action} className="space-y-3 pt-3">
            {csrfField}
            <input type="hidden" name="id" value={field.id} />

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Input
                name="label"
                label="Label"
                defaultValue={field.label}
                error={fieldError(state, 'label')}
              />
              <Input
                name="section"
                label="Section"
                defaultValue={field.section}
                hint="The group a profile form renders it under."
                error={fieldError(state, 'section')}
              />
              <Select
                name="visibilityDefault"
                label="Default visibility"
                defaultValue={field.visibilityDefault}
                options={PROFILE_FIELD_VISIBILITIES.map((value) => ({ value, label: value }))}
              />
              <Select
                name="status"
                label="Status"
                defaultValue={field.status}
                options={TAXONOMY_STATUSES.map((value) => ({ value, label: value }))}
              />
              <Input
                name="maxSelections"
                label="Max selections"
                type="number"
                min={1}
                mono
                defaultValue={field.maxSelections ?? ''}
                hint="Empty means no cap."
                error={fieldError(state, 'maxSelections')}
              />
              <Input
                name="unit"
                label="Unit"
                mono
                defaultValue={field.unit ?? ''}
                hint="Numbers only — cm, kg."
                error={fieldError(state, 'unit')}
              />
              <Input
                name="position"
                label="Position"
                type="number"
                min={0}
                mono
                defaultValue={field.position}
                error={fieldError(state, 'position')}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <Input
                name="hiddenIn"
                label="Hidden in"
                mono
                defaultValue={field.regionRules.hiddenIn.join(', ')}
                hint="Not offered at all. ISO-3166-1 alpha-2, comma-separated."
                error={fieldError(state, 'regionRules.hiddenIn')}
              />
              <Input
                name="visibleOnlyIn"
                label="Visible only in"
                mono
                defaultValue={field.regionRules.visibleOnlyIn.join(', ')}
                hint="When set, the only countries it is offered in."
                error={fieldError(state, 'regionRules.visibleOnlyIn')}
              />
              <Input
                name="requiredIn"
                label="Required in"
                mono
                defaultValue={field.regionRules.requiredIn.join(', ')}
                hint="Answering is mandatory there — PROF-3’s Canada rule."
                error={fieldError(state, 'regionRules.requiredIn')}
              />
            </div>

            <div className="flex flex-wrap items-center gap-6">
              <Checkbox name="required" label="Required" defaultChecked={field.required} />
              <Checkbox name="filterable" label="Filterable" defaultChecked={field.filterable} />
              <Checkbox
                name="premium"
                label="Premium"
                description="Only answerable on a paid plan."
                defaultChecked={field.premium}
              />
              <Checkbox
                name="recSignal"
                label="Recommendation signal"
                defaultChecked={field.recSignal}
              />
              <Button type="submit" loading={pending}>
                Save
              </Button>
            </div>

            <FormMessage state={state} success="Saved, and recorded in the audit log." />
          </form>
        </details>
      ) : null}
    </article>
  );
}

/** Where a field's choices come from, in words. */
function describeOptions(field: ProfileField): string {
  if (field.options.source === 'none') return 'none — free text, a number or a date';
  if (field.options.source === 'catalog') return `catalog: ${field.options.catalog}`;
  return `inline: ${field.options.options.length} option${
    field.options.options.length === 1 ? '' : 's'
  }`;
}

/** The three region lists as one sentence, or the honest "everywhere". */
function describeRegions(field: ProfileField): string {
  const { hiddenIn, visibleOnlyIn, requiredIn } = field.regionRules;
  const parts: string[] = [];

  if (visibleOnlyIn.length > 0) parts.push(`only in ${visibleOnlyIn.join(', ')}`);
  if (hiddenIn.length > 0) parts.push(`hidden in ${hiddenIn.join(', ')}`);
  if (requiredIn.length > 0) parts.push(`required in ${requiredIn.join(', ')}`);

  return parts.length === 0 ? 'everywhere, optional' : parts.join(' · ');
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
