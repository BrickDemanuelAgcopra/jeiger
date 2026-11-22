'use client';

/**
 * TASK-240 (PRD §12 q1347, ADR-179): the pieces a venue type draws on the
 * Create Event form.
 *
 * - {@link VenueTypeChips}: what a venue search result offers ("Pickleball
 *   court · 4 courts").
 * - {@link VenueTypeSelect}: a native select of types grouped by kind (Sports,
 *   Hospitality), used both as the venue search's filter and as the set-up's
 *   "Venue type".
 * - {@link VenueDetailFields}: one control per field of a type's `eventFields`,
 *   built from the registry's data — a field an administrator adds is drawn
 *   here with no release. Every control is named `detail.<key>`, the prefix
 *   `venueDetailsFromForm` reads, and every one is uncontrolled so a refused
 *   save keeps what was typed (`useKeptForm`).
 *
 * A required `boolean` is a Yes / No pair, never a lone checkbox: an unticked
 * box cannot tell "no" from "not answered", and the contracts' rule is that a
 * required yes-or-no asks for a decision, which `false` is.
 */

import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { Input } from '@jeiger/ui';
import {
  VENUE_TEXT_MAX,
  VENUE_TYPE_KINDS,
  type VenueDetailProblem,
  type VenueDetailValue,
  type VenueFieldDef,
  type VenueTypeKind,
} from '@jeiger/contracts';

/** The control name of one field's answer. */
export const detailName = (key: string): string => `detail.${key}`;

const NATIVE_FIELD =
  'h-10 w-full rounded-input border border-border bg-surface-sunken px-3.5 text-sm text-foreground ' +
  'focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-uv-soft focus-visible:outline-none ' +
  'disabled:cursor-not-allowed disabled:opacity-(--opacity-disabled)';

/* -------------------------------------------------------------------- chips */

export interface VenueTypeChip {
  readonly id: string;
  readonly name: string;
  readonly unitNoun: string;
  readonly units: number;
}

/** A search result's offered types, one small chip each. Nothing when it offers none. */
export function VenueTypeChips({
  types,
}: {
  readonly types: readonly VenueTypeChip[];
}): React.JSX.Element | null {
  const t = useTranslations('events.venue');
  if (types.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label={t('typesLabel')} data-testid="venue-types">
      {types.map((type) => (
        <li
          key={type.id}
          className="rounded-full border border-border bg-surface-muted px-2 py-0.5 text-xs text-foreground"
        >
          {type.units > 0
            ? t('typeChip', { name: type.name, units: type.units, noun: type.unitNoun })
            : type.name}
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------- select */

export interface VenueTypeOption {
  readonly id: string;
  readonly name: string;
  readonly kind: VenueTypeKind;
}

/** Types grouped by kind, in the contracts' kind order, each group in the order given. */
export function venueTypeGroups(
  types: readonly VenueTypeOption[],
): readonly { readonly kind: VenueTypeKind; readonly types: readonly VenueTypeOption[] }[] {
  return VENUE_TYPE_KINDS.map((kind) => ({
    kind,
    types: types.filter((type) => type.kind === kind),
  })).filter((group) => group.types.length > 0);
}

/**
 * A native `<select>` over venue types with an `<optgroup>` per kind — the kit's
 * `Select` has no groups. Labelled by `htmlFor`, never by a wrapping label.
 */
export function VenueTypeSelect({
  id,
  name,
  label,
  emptyLabel,
  types,
  value,
  onChange,
  disabled = false,
  error,
}: {
  readonly id: string;
  readonly name?: string;
  readonly label: string;
  readonly emptyLabel: string;
  readonly types: readonly VenueTypeOption[];
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly disabled?: boolean;
  readonly error?: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('events.venueSetup');
  const errorId = `${id}-error`;
  return (
    <div className="grid min-w-0 gap-1.5">
      <label htmlFor={id} className="type-caption text-foreground-muted">
        {label}
      </label>
      <select
        id={id}
        {...(name === undefined ? {} : { name })}
        value={value}
        disabled={disabled}
        onChange={(change) => onChange(change.target.value)}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={error === undefined ? undefined : errorId}
        className={NATIVE_FIELD}
      >
        <option value="">{emptyLabel}</option>
        {venueTypeGroups(types).map((group) => (
          <optgroup key={group.kind} label={t(`kind.${group.kind}`)}>
            {group.types.map((type) => (
              <option key={type.id} value={type.id}>
                {type.name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {error === undefined ? null : (
        <p id={errorId} className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------- fields */

type Translate = ReturnType<typeof useTranslations>;

/** One problem with one field, in this app's words; the API's sentence for a code it does not know. */
export function venueProblemText(
  t: Translate,
  field: VenueFieldDef | undefined,
  problem: Pick<VenueDetailProblem, 'code' | 'message'>,
): string {
  switch (problem.code) {
    case 'required':
      return t('problem.required');
    case 'range':
      return t('problem.range', { min: field?.min ?? 0, max: field?.max ?? 1_000_000 });
    case 'length':
      return t('problem.length', { max: field?.maxLength ?? VENUE_TEXT_MAX });
    case 'type':
      return field?.type === 'number' ? t('problem.number') : t('problem.option');
    case 'option':
    case 'unknown':
      return t('problem.option');
    default:
      return problem.message;
  }
}

export interface VenueDetailFieldsProps {
  readonly fields: readonly VenueFieldDef[];
  /** The saved answers, drawn as each control's default. */
  readonly values: Readonly<Record<string, VenueDetailValue>>;
  /** The sentence beside one field, by key. */
  readonly errorOf: (key: string) => string | undefined;
  readonly disabled?: boolean;
}

/** One control per field, in the registry's order. */
export function VenueDetailFields({
  fields,
  values,
  errorOf,
  disabled = false,
}: VenueDetailFieldsProps): React.JSX.Element | null {
  const prefix = useId();
  if (fields.length === 0) return null;
  return (
    <div className="flex flex-col gap-4" data-testid="venue-detail-fields">
      {fields.map((field) => (
        <VenueDetailField
          key={field.key}
          id={`${prefix}-${field.key}`}
          field={field}
          value={values[field.key]}
          error={errorOf(field.key)}
          disabled={disabled}
        />
      ))}
    </div>
  );
}

function VenueDetailField({
  id,
  field,
  value,
  error,
  disabled,
}: {
  readonly id: string;
  readonly field: VenueFieldDef;
  readonly value: VenueDetailValue | undefined;
  readonly error: string | undefined;
  readonly disabled: boolean;
}): React.JSX.Element {
  const t = useTranslations('events.venueSetup');
  const name = detailName(field.key);
  const label = field.required ? t('requiredLabel', { label: field.label }) : field.label;
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const describedBy =
    [field.help === undefined ? null : helpId, error === undefined ? null : errorId]
      .filter((part) => part !== null)
      .join(' ') || undefined;
  const help =
    field.help === undefined ? null : (
      <p id={helpId} className="text-xs text-foreground-subtle">
        {field.help}
      </p>
    );
  const message =
    error === undefined ? null : (
      <p id={errorId} className="text-xs text-danger">
        {error}
      </p>
    );

  switch (field.type) {
    case 'number': {
      const range =
        field.min !== undefined && field.max !== undefined
          ? t('rangeHint', { min: field.min, max: field.max })
          : undefined;
      const hint = [
        field.help,
        range,
        field.unit === undefined ? undefined : t('unitHint', { unit: field.unit }),
      ]
        .filter((part) => part !== undefined)
        .join(' · ');
      return (
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          step={1}
          name={name}
          label={label}
          {...(field.min === undefined ? {} : { min: field.min })}
          {...(field.max === undefined ? {} : { max: field.max })}
          defaultValue={typeof value === 'number' ? String(value) : undefined}
          hint={hint.length > 0 ? hint : undefined}
          error={error}
          aria-required={field.required}
          disabled={disabled}
        />
      );
    }
    case 'text':
      return (
        <Input
          id={id}
          name={name}
          label={label}
          maxLength={field.maxLength ?? VENUE_TEXT_MAX}
          defaultValue={typeof value === 'string' ? value : undefined}
          hint={field.help}
          error={error}
          aria-required={field.required}
          disabled={disabled}
        />
      );
    case 'single_select':
      return (
        <div className="grid min-w-0 gap-1.5">
          <label htmlFor={id} className="type-caption text-foreground-muted">
            {label}
          </label>
          <select
            id={id}
            name={name}
            defaultValue={typeof value === 'string' ? value : ''}
            disabled={disabled}
            aria-required={field.required}
            aria-invalid={error === undefined ? undefined : true}
            aria-describedby={describedBy}
            className={NATIVE_FIELD}
          >
            <option value="">{t('choose')}</option>
            {(field.options ?? []).map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
          {help}
          {message}
        </div>
      );
    case 'multi_select': {
      const chosen = Array.isArray(value) ? value : [];
      return (
        <fieldset
          className="flex flex-col gap-1.5"
          aria-describedby={describedBy}
          aria-invalid={error === undefined ? undefined : true}
        >
          <legend className="type-caption mb-1 text-foreground-muted">{label}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            {(field.options ?? []).map((option) => (
              <label key={option.key} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name={name}
                  value={option.key}
                  defaultChecked={chosen.includes(option.key)}
                  disabled={disabled}
                />
                {option.label}
              </label>
            ))}
          </div>
          {help}
          {message}
        </fieldset>
      );
    }
    case 'boolean': {
      const answer = typeof value === 'boolean' ? value : undefined;
      return (
        <fieldset
          className="flex flex-col gap-1.5"
          aria-describedby={describedBy}
          aria-invalid={error === undefined ? undefined : true}
          aria-required={field.required}
        >
          <legend className="type-caption mb-1 text-foreground-muted">{label}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name={name}
                value="yes"
                defaultChecked={answer === true}
                disabled={disabled}
              />
              {t('yes')}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name={name}
                value="no"
                defaultChecked={answer === false}
                disabled={disabled}
              />
              {t('no')}
            </label>
            {field.required ? null : (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name={name}
                  value=""
                  defaultChecked={answer === undefined}
                  disabled={disabled}
                />
                {t('unanswered')}
              </label>
            )}
          </div>
          {help}
          {message}
        </fieldset>
      );
    }
  }
}
