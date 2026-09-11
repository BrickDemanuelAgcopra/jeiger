'use client';

import { useId, type ReactNode } from 'react';
import { cn } from '../lib/cn.js';
import { Icon } from './icon.js';
import { IconButton } from './icon-button.js';
import { Tag } from './tag.js';

export interface FilterOption {
  id: string;
  label: string;
}

/** A stable empty default, so an unselected bar does not re-render its chips. */
const NO_SELECTION: readonly string[] = [];

export interface FilterBarProps {
  filters: readonly FilterOption[];
  /** Ids of the active filters. */
  selected?: readonly string[];
  onToggle?: (id: string, selected: boolean) => void;
  /** Opens the advanced filter panel (`filters.advanced`, PDD §6). */
  onOpenAdvanced?: () => void;
  /** Names the set for a screen reader, e.g. "Filter the home feed". */
  label?: string;
  className?: string;
  children?: ReactNode;
}

/**
 * The quick-filter chip row above a feed or result list (feature map §5, §6).
 *
 * A `<ul>` rather than a row of loose buttons, so a screen reader announces
 * "list, 10 items" and the reader knows how far the row goes before committing
 * to it — the imported design renders a bare flex container, which reads as ten
 * unrelated buttons.
 *
 * The advanced-filter control is gated by the caller, never here: whether the
 * user *may* open it is a `can('filters.advanced')` decision, and a component
 * that hid it based on a plan would be exactly the client-side plan conditional
 * CLAUDE.md forbids.
 */
export function FilterBar({
  filters,
  selected = NO_SELECTION,
  onToggle,
  onOpenAdvanced,
  label = 'Filters',
  className,
  children,
}: FilterBarProps) {
  const listId = useId();
  const active = new Set(selected);

  return (
    <div data-slot="filter-bar" className={cn('flex flex-wrap items-center gap-2', className)}>
      {onOpenAdvanced ? (
        <IconButton
          label="Open advanced filters"
          size="sm"
          variant="secondary"
          onClick={onOpenAdvanced}
        >
          <Icon name="sliders-horizontal" />
        </IconButton>
      ) : null}

      <ul id={listId} aria-label={label} className="contents">
        {filters.map((filter) => (
          <li key={filter.id}>
            <Tag
              size="sm"
              selected={active.has(filter.id)}
              onToggle={(next) => onToggle?.(filter.id, next)}
            >
              {filter.label}
            </Tag>
          </li>
        ))}
      </ul>

      {children}
    </div>
  );
}
