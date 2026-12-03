'use client';

import { cva, type VariantProps } from 'class-variance-authority';
import { useId, type ComponentProps, type ReactNode } from 'react';
import { cn } from '../lib/cn.js';
import { Icon } from './icon.js';

const selectVariants = cva(
  [
    'w-full appearance-none rounded-input border border-border bg-surface-sunken',
    'type-body-sm cursor-pointer pr-10 pl-3.5 text-foreground outline-none',
    'inset-shadow-edge transition-[border-color,box-shadow] duration-(--dur-fast)',
    'focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-uv-soft',
    'disabled:cursor-not-allowed disabled:opacity-(--opacity-disabled)',
    'motion-reduce:transition-none',
  ],
  {
    variants: { size: { md: 'h-10', lg: 'h-12' } },
    defaultVariants: { size: 'md' },
  },
);

export type SelectOption = string | { value: string; label: string; disabled?: boolean };

export interface SelectProps
  extends
    Omit<ComponentProps<'select'>, 'size' | 'children' | 'onChange'>,
    VariantProps<typeof selectVariants> {
  label?: ReactNode;
  hint?: ReactNode;
  options: readonly SelectOption[];
  onChange?: (value: string) => void;
  containerClassName?: string;
}

/**
 * A styled native `<select>`.
 *
 * Native on purpose. A custom listbox would have to reimplement typeahead,
 * arrow-key navigation, and the platform pickers that iOS and Android open for
 * a native control — and would still be worse on a phone, which is where most
 * of this product is used. Appearance is stripped and the chevron is drawn, so
 * it matches `Input` without giving up the platform behaviour.
 */
export function Select({
  className,
  containerClassName,
  size,
  label,
  hint,
  options,
  onChange,
  id,
  ...props
}: SelectProps) {
  const generatedId = useId();
  const selectId = id ?? generatedId;
  const hintId = `${selectId}-hint`;

  return (
    <div data-slot="field" className={cn('grid min-w-0 gap-1.5', containerClassName)}>
      {label ? (
        <label htmlFor={selectId} className="type-caption text-foreground-muted">
          {label}
        </label>
      ) : null}

      <div className="relative block">
        <select
          // Remount when the stored value changes (TASK-253). React resets a
          // `<form action>` after the action, and a mounted `<select>` ignores
          // a new `defaultValue`, so the reset put back the option selected at
          // mount: a saved "$$" read "—" until a reload. A controlled select
          // passes no `defaultValue` and is never keyed.
          key={props.defaultValue === undefined ? undefined : String(props.defaultValue)}
          id={selectId}
          data-slot="select"
          aria-describedby={hint ? hintId : undefined}
          onChange={(event) => onChange?.(event.target.value)}
          className={cn(selectVariants({ size }), className)}
          {...props}
        >
          {options.map((option) => {
            const value = typeof option === 'string' ? option : option.value;
            const text = typeof option === 'string' ? option : option.label;
            const disabled = typeof option === 'string' ? undefined : option.disabled;
            return (
              <option key={value} value={value} disabled={disabled}>
                {text}
              </option>
            );
          })}
        </select>
        <Icon
          name="chevron-down"
          className="pointer-events-none absolute top-1/2 right-3.5 size-4 -translate-y-1/2 text-foreground-subtle"
        />
      </div>

      {hint ? (
        <span id={hintId} className="type-caption text-foreground-subtle">
          {hint}
        </span>
      ) : null}
    </div>
  );
}
