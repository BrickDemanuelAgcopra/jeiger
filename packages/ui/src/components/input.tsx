'use client';

import { cva, type VariantProps } from 'class-variance-authority';
import { useId, type ComponentProps, type ReactNode } from 'react';
import { cn } from '../lib/cn.js';

const fieldVariants = cva(
  [
    'flex items-center gap-2.5 rounded-input border bg-surface-sunken px-3.5',
    'transition-[border-color,box-shadow] duration-(--dur-fast)',
    'inset-shadow-edge',
    // The ring lives on the wrapper, not the bare <input>, because the visible
    // control is the whole field including its leading and trailing slots
    // (WCAG 2.4.7 — the focus indicator must enclose what is focused).
    'has-[input:focus-visible]:ring-3 has-[input:focus-visible]:ring-uv-soft',
    'motion-reduce:transition-none',
  ],
  {
    variants: {
      size: { md: 'h-10', lg: 'h-12' },
      invalid: {
        true: 'border-danger has-[input:focus-visible]:ring-danger-soft',
        false: 'border-border has-[input:focus-visible]:border-ring',
      },
    },
    defaultVariants: { size: 'md', invalid: false },
  },
);

export interface InputProps
  extends Omit<ComponentProps<'input'>, 'size'>, VariantProps<typeof fieldVariants> {
  label?: ReactNode;
  /** Helper text below the field. Suppressed while `error` is showing. */
  hint?: ReactNode;
  /** Validation message. Sets `aria-invalid` and is announced politely. */
  error?: ReactNode;
  leading?: ReactNode;
  trailing?: ReactNode;
  /** Tabular voice for prices, phone numbers, times and codes. */
  mono?: boolean;
  containerClassName?: string;
}

/**
 * A text field with label, hint/error and leading/trailing slots.
 *
 * The imported design wraps the input in a bare `<label>` and leaves the hint
 * unassociated, so a screen reader announces the label but never the constraint
 * or the error. Here the hint and error are wired through `aria-describedby`,
 * the error is `role="alert"`, and `aria-invalid` is set — which is what makes
 * the field usable when validation fails (WCAG 3.3.1, 3.3.3).
 *
 * ## Browser autocomplete is opt-in
 *
 * `autoComplete` defaults to `"off"`. Without it, Chrome keeps every value
 * typed into a field of a given `name` and offers it again in any later form
 * with that name — a product called `name`, a group called `name` — so one
 * mistyped entry comes back as a suggestion, and picking it (Enter, Tab or a
 * tap) replaces what somebody meant to type. A field that should be filled
 * from the browser says what it is with its WHATWG token (`email`,
 * `current-password`, `tel`, `address-line1`…), which is what every sign-in,
 * address and phone field here already does (TASK-277; MDN "How to turn off
 * form autocompletion").
 */
export function Input({
  className,
  containerClassName,
  size,
  label,
  hint,
  error,
  leading,
  trailing,
  mono,
  id,
  autoComplete = 'off',
  ...props
}: InputProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  const describedBy = [error ? errorId : null, hint && !error ? hintId : null]
    .filter(Boolean)
    .join(' ');

  return (
    <div data-slot="field" className={cn('grid min-w-0 gap-1.5', containerClassName)}>
      {label ? (
        <label htmlFor={inputId} className="type-caption text-foreground-muted">
          {label}
        </label>
      ) : null}

      <div className={fieldVariants({ size, invalid: Boolean(error) })}>
        {leading ? (
          <span aria-hidden="true" className="flex text-foreground-subtle">
            {leading}
          </span>
        ) : null}
        <input
          id={inputId}
          data-slot="input"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy || undefined}
          autoComplete={autoComplete}
          className={cn(
            'min-w-0 flex-1 bg-transparent text-foreground outline-none',
            'placeholder:text-foreground-subtle',
            mono ? 'type-mono' : 'type-body-sm',
            className,
          )}
          {...props}
        />
        {trailing ? <span className="flex text-foreground-subtle">{trailing}</span> : null}
      </div>

      {error ? (
        <span id={errorId} role="alert" className="type-caption text-danger">
          {error}
        </span>
      ) : hint ? (
        <span id={hintId} className="type-caption text-foreground-subtle">
          {hint}
        </span>
      ) : null}
    </div>
  );
}
