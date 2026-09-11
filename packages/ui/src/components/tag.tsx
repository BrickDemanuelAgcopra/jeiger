'use client';

import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { cn } from '../lib/cn.js';
import { Icon } from './icon.js';

const tagVariants = cva(
  [
    'inline-flex items-center gap-1.5 rounded-pill border whitespace-nowrap',
    'font-body font-medium transition-colors duration-(--dur-fast)',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
    'motion-reduce:transition-none',
  ],
  {
    variants: {
      size: {
        sm: 'h-7 px-2.5 text-xs [&_svg]:size-3.5',
        md: 'h-8.5 px-3.5 text-sm [&_svg]:size-4',
      },
      selected: {
        // Selected chips invert rather than tint: at chip size a tint is too
        // weak to read as "on" at a glance, and inversion holds up in both
        // themes without a second colour.
        true: 'border-foreground bg-foreground text-foreground-inverse',
        false: 'border-border bg-surface-muted text-foreground hover:bg-surface-sunken',
      },
    },
    defaultVariants: { size: 'md', selected: false },
  },
);

export interface TagProps
  extends Omit<React.ComponentProps<'button'>, 'onToggle'>, VariantProps<typeof tagVariants> {
  /** Controlled selection. Omit for an uncontrolled chip. */
  selected?: boolean;
  onToggle?: (selected: boolean) => void;
  icon?: React.ReactNode;
  /** Show a remove affordance. Renders a *sibling* button, never a nested one. */
  removable?: boolean;
  onRemove?: () => void;
  /** Names the remove control, e.g. `Remove Food filter`. */
  removeLabel?: string;
}

/**
 * A selectable chip: search filters, topics, interests, event theme products.
 *
 * `aria-pressed` rather than a checkbox role, because a filter chip toggles a
 * view rather than submitting a value.
 *
 * The imported design nests the remove "×" as a `<span onClick>` *inside* the
 * chip button. That is invalid HTML (interactive content inside a button) and
 * unreachable by keyboard, so here the two controls are siblings inside a
 * wrapper: the chip toggles, the × removes, and both are tabbable.
 */
export function Tag({
  className,
  size,
  selected,
  onToggle,
  icon,
  removable,
  onRemove,
  removeLabel,
  children,
  onClick,
  ...props
}: TagProps) {
  const chip = (
    <button
      type="button"
      data-slot="tag"
      aria-pressed={selected}
      className={cn(
        tagVariants({ size, selected: selected ?? false }),
        // The two controls read as one pill: the chip keeps the left cap, the
        // remove button the right, and they share a single border run.
        removable && 'rounded-r-none border-r-0 pr-2',
        className,
      )}
      onClick={(event) => {
        onClick?.(event);
        onToggle?.(!selected);
      }}
      {...props}
    >
      {icon}
      {children}
    </button>
  );

  if (!removable) return chip;

  return (
    <span data-slot="tag-group" className="inline-flex items-center">
      {chip}
      <button
        type="button"
        data-slot="tag-remove"
        aria-label={removeLabel ?? `Remove ${typeof children === 'string' ? children : 'item'}`}
        onClick={onRemove}
        className={cn(
          tagVariants({ size, selected: selected ?? false }),
          'rounded-l-none border-l-0 px-2 opacity-(--opacity-muted) hover:opacity-100',
        )}
      >
        <Icon name="x" className="size-3.5" />
      </button>
    </span>
  );
}
