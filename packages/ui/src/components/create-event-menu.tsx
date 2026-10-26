'use client';

import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import type { ReactNode } from 'react';

import { Button } from './button.js';
import { Icon } from './icon.js';

export interface CreateEventMenuChild {
  /** The entry's own label — "Create Meetup Event", "Set Up a Date". */
  readonly label: string;
  /** Pressed; the caller runs the entry's own gate (sign-in, upgrade) first. */
  readonly onSelect: () => void;
  /** The entry's own Upgrade mark, or nothing. */
  readonly mark?: ReactNode;
}

export interface CreateEventMenuProps {
  /** "Create Event". */
  readonly label: string;
  /** `null` draws no Meetup entry (its gate said `hide`). */
  readonly meetup: CreateEventMenuChild | null;
  /** `null` draws no Date entry. */
  readonly date: CreateEventMenuChild | null;
  readonly disabled?: boolean;
}

/**
 * **Create Event ▸ Create Meetup Event / Set Up a Date** as a button and its
 * menu — the product page's form of the masonry card's submenu (PRD §12 q1290).
 *
 * Each child keeps its own gate and its own Upgrade mark; the button is absent
 * when neither child is shown, rather than opening onto nothing. Radix supplies
 * the keyboard: Enter, Space or ArrowDown opens it, arrows move, Escape closes
 * and focus returns to the button.
 */
export function CreateEventMenu({
  label,
  meetup,
  date,
  disabled = false,
}: CreateEventMenuProps): React.JSX.Element | null {
  if (meetup === null && date === null) return null;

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
          {meetup === null ? null : (
            <DropdownMenu.Item onSelect={meetup.onSelect} className="jg-menu-item">
              <Icon name="users" className="size-4" />
              {meetup.label}
              {meetup.mark}
            </DropdownMenu.Item>
          )}
          {date === null ? null : (
            <DropdownMenu.Item onSelect={date.onSelect} className="jg-menu-item text-uv">
              <Icon name="calendar-heart" className="size-4" />
              {date.label}
              {date.mark}
            </DropdownMenu.Item>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
