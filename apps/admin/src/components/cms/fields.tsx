'use client';

/**
 * The CMS editor's controls (P90c). Every one is **controlled** — the body is
 * React state and the form posts it whole as JSON — and every one takes the
 * body path its value lives at, so an error the API names for that path
 * (`locales.en.title`, `items.2.labels.fr`) is drawn under the control that
 * holds it, with `aria-describedby`.
 */

import { useId } from 'react';
import type { FieldError } from '@jeiger/contracts';

import { cmsErrorAt } from '@/lib/cms-consoles';
import { isoToUtcInput, nullIfBlank, utcInputToIso } from '@/lib/cms-editing';

const CONTROL =
  'w-full rounded-card border border-border bg-surface px-2 py-1.5 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-70';

export interface FieldProps {
  readonly label: string;
  /** The body path this control writes — what an error is matched on. */
  readonly path: string;
  readonly errors: readonly FieldError[];
  readonly hint?: string;
}

function Shell({
  id,
  label,
  hint,
  error,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint?: string | undefined;
  readonly error: string | undefined;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="grid min-w-0 gap-1">
      <label htmlFor={id} className="type-caption text-foreground-muted">
        {label}
      </label>
      {children}
      {hint === undefined || error !== undefined ? null : (
        <span id={`${id}-hint`} className="text-xs text-foreground-subtle">
          {hint}
        </span>
      )}
      {error === undefined ? null : (
        <span id={`${id}-error`} className="text-sm text-danger">
          {error}
        </span>
      )}
    </div>
  );
}

function describedBy(id: string, hint: string | undefined, error: string | undefined) {
  if (error !== undefined) return `${id}-error`;
  return hint === undefined ? undefined : `${id}-hint`;
}

/** A required or optional line of text. `nullable` writes `null` for a blank. */
export function TextField({
  label,
  path,
  errors,
  hint,
  value,
  onChange,
  nullable = false,
  multiline = false,
  mono = false,
}: FieldProps & {
  readonly value: string | null;
  readonly onChange: (value: string | null) => void;
  readonly nullable?: boolean;
  readonly multiline?: boolean;
  readonly mono?: boolean;
}): React.JSX.Element {
  const id = useId();
  const error = cmsErrorAt(errors, path);
  const common = {
    id,
    value: value ?? '',
    'aria-invalid': error === undefined ? undefined : true,
    'aria-describedby': describedBy(id, hint, error),
    className: `${CONTROL} ${mono ? 'font-mono' : ''}`,
  } as const;
  const change = (next: string) => {
    onChange(nullable ? nullIfBlank(next) : next);
  };
  return (
    <Shell id={id} label={label} hint={hint} error={error}>
      {multiline ? (
        <textarea
          {...common}
          rows={4}
          onChange={(event) => {
            change(event.target.value);
          }}
        />
      ) : (
        <input
          {...common}
          type="text"
          onChange={(event) => {
            change(event.target.value);
          }}
        />
      )}
    </Shell>
  );
}

export function NumberField({
  label,
  path,
  errors,
  hint,
  value,
  min,
  max,
  onChange,
}: FieldProps & {
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly onChange: (value: number) => void;
}): React.JSX.Element {
  const id = useId();
  const error = cmsErrorAt(errors, path);
  return (
    <Shell id={id} label={label} hint={hint} error={error}>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        value={Number.isFinite(value) ? value : ''}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={describedBy(id, hint, error)}
        className={CONTROL}
        onChange={(event) => {
          onChange(event.target.value === '' ? Number.NaN : Number(event.target.value));
        }}
      />
    </Shell>
  );
}

export function SelectField<T extends string>({
  label,
  path,
  errors,
  hint,
  value,
  options,
  onChange,
}: FieldProps & {
  readonly value: T;
  readonly options: readonly { readonly value: T; readonly label: string }[];
  readonly onChange: (value: T) => void;
}): React.JSX.Element {
  const id = useId();
  const error = cmsErrorAt(errors, path);
  return (
    <Shell id={id} label={label} hint={hint} error={error}>
      <select
        id={id}
        value={value}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={describedBy(id, hint, error)}
        className={CONTROL}
        onChange={(event) => {
          const next = options.find((option) => option.value === event.target.value);
          if (next !== undefined) onChange(next.value);
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </Shell>
  );
}

export function CheckField({
  label,
  path,
  errors,
  hint,
  checked,
  onChange,
}: FieldProps & {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}): React.JSX.Element {
  const id = useId();
  const error = cmsErrorAt(errors, path);
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="flex items-start gap-2 text-sm">
        <input
          id={id}
          type="checkbox"
          checked={checked}
          aria-describedby={describedBy(id, hint, error)}
          className="mt-1 size-4"
          onChange={(event) => {
            onChange(event.target.checked);
          }}
        />
        <span>{label}</span>
      </label>
      {hint === undefined || error !== undefined ? null : (
        <span id={`${id}-hint`} className="pl-6 text-xs text-foreground-subtle">
          {hint}
        </span>
      )}
      {error === undefined ? null : (
        <span id={`${id}-error`} className="pl-6 text-sm text-danger">
          {error}
        </span>
      )}
    </div>
  );
}

/** An instant, entered and shown in UTC; blank is open-ended. */
export function UtcDateTimeField({
  label,
  path,
  errors,
  value,
  onChange,
}: FieldProps & {
  readonly value: string | null;
  readonly onChange: (value: string | null) => void;
}): React.JSX.Element {
  const id = useId();
  const error = cmsErrorAt(errors, path);
  const hint = 'UTC. Leave blank for no limit.';
  return (
    <Shell id={id} label={`${label} (UTC)`} hint={hint} error={error}>
      <input
        id={id}
        type="datetime-local"
        value={isoToUtcInput(value)}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={describedBy(id, hint, error)}
        className={CONTROL}
        onChange={(event) => {
          onChange(utcInputToIso(event.target.value));
        }}
      />
    </Shell>
  );
}

/** A group of checkboxes over a closed vocabulary. */
export function CheckList<T extends string>({
  legend,
  path,
  errors,
  options,
  values,
  onChange,
  collapsed = false,
}: {
  readonly legend: string;
  readonly path: string;
  readonly errors: readonly FieldError[];
  readonly options: readonly { readonly value: T; readonly label: string }[];
  readonly values: readonly T[];
  readonly onChange: (values: T[]) => void;
  /** A long list (roles, flags) starts folded, with the chosen ones named. */
  readonly collapsed?: boolean;
}): React.JSX.Element {
  const error = errors.find((entry) => entry.path === path || entry.path.startsWith(`${path}.`));
  const boxes = (
    <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
      {options.map((option) => (
        <label key={option.value} className="flex items-center gap-1.5 text-sm">
          <input
            type="checkbox"
            className="size-4"
            checked={values.includes(option.value)}
            onChange={(event) => {
              const without = values.filter((value) => value !== option.value);
              onChange(event.target.checked ? [...without, option.value] : without);
            }}
          />
          <span>{option.label}</span>
        </label>
      ))}
    </div>
  );
  return (
    <fieldset className="min-w-0">
      <legend className="type-caption text-foreground-muted">{legend}</legend>
      {collapsed ? (
        <details>
          <summary className="cursor-pointer text-sm">
            {values.length === 0 ? 'Any' : values.join(', ')}
          </summary>
          <div className="max-h-56 overflow-y-auto">{boxes}</div>
        </details>
      ) : (
        boxes
      )}
      {error === undefined ? null : <p className="text-sm text-danger">{error.message}</p>}
    </fieldset>
  );
}

/** Every error under a row that no control on it drew — so none is ever lost. */
export function RowErrors({
  errors,
  shown,
}: {
  readonly errors: readonly FieldError[];
  /** Paths a control on the row already renders. */
  readonly shown: readonly string[];
}): React.JSX.Element | null {
  const rest = errors.filter((error) => !shown.includes(error.path));
  if (rest.length === 0) return null;
  return (
    <ul className="list-disc pl-5 text-sm text-danger">
      {rest.map((error) => (
        <li key={`${error.path}:${error.code}:${error.message}`}>
          {error.path.length === 0 ? '' : <code className="text-xs">{error.path}</code>}{' '}
          {error.message}
        </li>
      ))}
    </ul>
  );
}

/** The editor's row controls: move up, move down, remove. */
export function RowTools({
  label,
  index,
  count,
  onMove,
  onRemove,
}: {
  readonly label: string;
  readonly index: number;
  readonly count: number;
  readonly onMove: (to: number) => void;
  readonly onRemove: () => void;
}): React.JSX.Element {
  const button =
    'rounded border border-border px-2 py-0.5 text-xs text-foreground hover:bg-surface-muted disabled:opacity-40';
  return (
    <div className="flex gap-1">
      <button
        type="button"
        className={button}
        disabled={index === 0}
        aria-label={`Move ${label} up`}
        onClick={() => {
          onMove(index - 1);
        }}
      >
        Up
      </button>
      <button
        type="button"
        className={button}
        disabled={index === count - 1}
        aria-label={`Move ${label} down`}
        onClick={() => {
          onMove(index + 1);
        }}
      >
        Down
      </button>
      <button
        type="button"
        className={`${button} text-danger`}
        aria-label={`Remove ${label}`}
        onClick={onRemove}
      >
        Remove
      </button>
    </div>
  );
}
