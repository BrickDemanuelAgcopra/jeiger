'use client';

import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import { useId, type ComponentProps, type ReactNode } from 'react';
import { cn } from '../lib/cn.js';
import { Icon } from './icon.js';

export interface CheckboxProps extends Omit<
  ComponentProps<typeof CheckboxPrimitive.Root>,
  'children'
> {
  label?: ReactNode;
  description?: ReactNode;
  containerClassName?: string;
}

/**
 * A checkbox with an optional label and description.
 *
 * Radix supplies the parts the imported design hand-rolls with a `role` on a
 * `<span>`: a real focusable control, Space to toggle, the indeterminate state,
 * and a hidden native input so the value reaches a surrounding `<form>`.
 *
 * The description is wired through `aria-describedby` rather than left as
 * adjacent text, so "Otherwise the venue is asked once the event is confirmed"
 * is actually announced with the control it qualifies.
 */
export function Checkbox({
  className,
  containerClassName,
  label,
  description,
  id,
  ...props
}: CheckboxProps) {
  const generatedId = useId();
  const boxId = id ?? generatedId;
  const descriptionId = `${boxId}-description`;

  const box = (
    <CheckboxPrimitive.Root
      id={boxId}
      data-slot="checkbox"
      aria-describedby={description ? descriptionId : undefined}
      className={cn(
        'grid size-5 shrink-0 place-items-center rounded-xs border',
        'border-border-strong bg-surface-sunken',
        'transition-[background-color,border-color,transform] duration-(--dur-fast) ease-spring',
        'data-[state=checked]:border-brand data-[state=checked]:bg-brand',
        'data-[state=indeterminate]:border-brand data-[state=indeterminate]:bg-brand',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
        'disabled:cursor-not-allowed disabled:opacity-(--opacity-disabled)',
        'motion-reduce:transition-none',
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator className="text-brand-foreground">
        <Icon name="check" className="size-3 [&_path]:stroke-[3.5]" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );

  if (!label && !description) return box;

  return (
    <div data-slot="checkbox-field" className={cn('flex items-start gap-3', containerClassName)}>
      {box}
      <div className="grid gap-0.5">
        {label ? (
          <label htmlFor={boxId} className="type-body-sm cursor-pointer font-medium">
            {label}
          </label>
        ) : null}
        {description ? (
          <span id={descriptionId} className="type-caption text-foreground-subtle">
            {description}
          </span>
        ) : null}
      </div>
    </div>
  );
}
