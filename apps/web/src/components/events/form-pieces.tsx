'use client';

/**
 * The boxes the Create Event first screens share — the occasion forms
 * (TASK-251), the Meetup's (TASK-258) and the Date's (TASK-259): a titled
 * fieldset, a native checkbox that posts `on` with no script, and a textarea
 * with its hint and its error tied to it.
 */

import { useId } from 'react';

import { TEXTAREA_CLASS } from '@/components/events/event-fields';

export function FormSection({
  title,
  testId,
  children,
}: {
  readonly title: string;
  readonly testId?: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <fieldset className="flex flex-col gap-3" data-testid={testId}>
      <legend className="type-h3 mb-2">{title}</legend>
      {children}
    </fieldset>
  );
}

/** A native box: it posts `on` with no script, and a refusal keeps it as it was. */
export function Toggle({
  name,
  label,
  on,
  error,
}: {
  readonly name: string;
  readonly label: string;
  readonly on: boolean;
  readonly error?: string | undefined;
}): React.JSX.Element {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-3">
        <input
          id={id}
          type="checkbox"
          name={name}
          defaultChecked={on}
          className="size-4.5 shrink-0 accent-brand"
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={error === undefined ? undefined : `${id}-error`}
        />
        <label htmlFor={id} className="type-body-sm cursor-pointer">
          {label}
        </label>
      </div>
      {error === undefined ? null : (
        <p id={`${id}-error`} role="alert" className="type-caption text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export function TextArea({
  label,
  name,
  hint,
  maxLength,
  defaultValue,
  error,
}: {
  readonly label: string;
  readonly name: string;
  readonly hint?: string;
  readonly maxLength?: number;
  readonly defaultValue?: string | undefined;
  readonly error?: string | undefined;
}): React.JSX.Element {
  const id = useId();
  const described = [
    hint === undefined ? null : `${id}-hint`,
    error === undefined ? null : `${id}-error`,
  ]
    .filter((value) => value !== null)
    .join(' ');
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="type-caption text-foreground-muted">
        {label}
      </label>
      <textarea
        id={id}
        name={name}
        rows={3}
        maxLength={maxLength}
        defaultValue={defaultValue}
        className={TEXTAREA_CLASS}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={described.length === 0 ? undefined : described}
      />
      {hint === undefined ? null : (
        <p id={`${id}-hint`} className="type-caption text-foreground-muted">
          {hint}
        </p>
      )}
      {error === undefined ? null : (
        <p id={`${id}-error`} role="alert" className="type-caption text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
