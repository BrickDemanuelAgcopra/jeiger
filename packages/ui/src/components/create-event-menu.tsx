'use client';

import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import type { ReactNode } from 'react';

import { Button } from './button.js';
import { Icon, type IconName } from './icon.js';

export interface CreateEventMenuChild {
  /** The entry's own label — "Create Meetup Event", "Set Up a Date". */
  readonly label: string;
  /** Pressed; the caller runs the entry's own gate (sign-in, upgrade) first. */
  readonly onSelect: () => void;
  /** The entry's own Upgrade mark, or nothing. */
  readonly mark?: ReactNode;
  /**
   * TASK-200 (PRD §12 q1254): why this viewer cannot use the entry. Given, it is
   * drawn `aria-disabled` with the sentence, stays focusable, and a press fires
   * nothing — never hidden, never a press that silently fails.
   */
  readonly unavailable?: string;
}

export interface CreateEventMenuProps {
  /** "Create Event". */
  readonly label: string;
  /** `null` draws no Meetup entry. */
  readonly meetup: CreateEventMenuChild | null;
  /** `null` draws no Date entry. */
  readonly date: CreateEventMenuChild | null;
  /**
   * TASK-251b (PRD §12 q1479): a venue's further entries — Host a Party, Get a
   * Friendly Game Going — after the two children, each with its own icon.
   */
  readonly extras?: readonly (CreateEventMenuChild & {
    readonly key: string;
    readonly icon: IconName;
  })[];
  readonly disabled?: boolean;
}

/**
 * **Create Event ▸ Create Meetup Event / Set Up a Date** as a button and its
 * menu — the product page's form of the masonry card's submenu (PRD §12 q1290).
 *
 * Each child keeps its own gate and its own Upgrade mark, and one `can()`
 * refused for a reason no upgrade reaches is drawn disabled with that reason
 * (q1254); the button is absent only when the caller passes neither child. Radix supplies
 * the keyboard: Enter, Space or ArrowDown opens it, arrows move, Escape closes
 * and focus returns to the button.
 */
const NO_EXTRAS: NonNullable<CreateEventMenuProps['extras']> = [];

export function CreateEventMenu({
  label,
  meetup,
  date,
  extras = NO_EXTRAS,
  disabled = false,
}: CreateEventMenuProps): React.JSX.Element | null {
  if (meetup === null && date === null && extras.length === 0) return null;

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button size="sm" disabled={disabled}>
          <Icon name="calendar-plus" />
          {label}
          <Icon name="chevron-down" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="start" sideOffset={6} className="jg-menu">
          {meetup === null ? null : <Child child={meetup} icon="users" />}
          {date === null ? null : <Child child={date} icon="calendar-heart" tone="text-uv" />}
          {extras.map((extra) => (
            <Child key={extra.key} child={extra} icon={extra.icon} />
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** One child: pressable, or (given a reason) drawn and inert. */
function Child({
  child,
  icon,
  tone,
}: {
  readonly child: CreateEventMenuChild;
  readonly icon: IconName;
  readonly tone?: string;
}): React.JSX.Element {
  if (child.unavailable !== undefined) {
    // q1254: `aria-disabled` rather than Radix's `disabled`, which would take
    // the entry, and its reason, out of keyboard reach (q1302's rule).
    return (
      <DropdownMenu.Item
        aria-disabled="true"
        onSelect={(event) => event.preventDefault()}
        className="jg-menu-item"
      >
        <Icon name={icon} className="size-4" />
        <span className="flex flex-col">
          <span>{child.label}</span>
          <span className="type-caption">{child.unavailable}</span>
        </span>
      </DropdownMenu.Item>
    );
  }
  return (
    <DropdownMenu.Item
      onSelect={child.onSelect}
      className={tone === undefined ? 'jg-menu-item' : `jg-menu-item ${tone}`}
    >
      <Icon name={icon} className="size-4" />
      {child.label}
      {child.mark}
    </DropdownMenu.Item>
  );
}
