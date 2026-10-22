'use client';

import type { VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { chipVariants } from '../lib/chip.js';
import { cn } from '../lib/cn.js';
import { Icon } from './icon.js';

/**
 * The chip's look is the kit's `chipVariants` (`lib/chip.ts`): a glass plate at
 * rest, an inverted solid pill when selected. A removable chip keeps the solid
 * material, because its × shares the pill's border run and stays solid.
 */
const tagVariants = chipVariants;

export interface TagProps
  extends
    Omit<React.ComponentProps<'button'>, 'onToggle'>,
    Omit<VariantProps<typeof tagVariants>, 'material'> {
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
        tagVariants({
          size,
          selected: selected ?? false,
          material: removable === true ? 'solid' : 'glass',
        }),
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
          tagVariants({ size, selected: selected ?? false, material: 'solid' }),
          'rounded-l-none border-l-0 px-2 opacity-(--opacity-muted) hover:opacity-100',
        )}
      >
        <Icon name="x" className="size-3.5" />
      </button>
    </span>
  );
}
