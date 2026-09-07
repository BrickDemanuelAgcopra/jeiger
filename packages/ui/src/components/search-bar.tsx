import { type ComponentProps, type ReactNode } from 'react';
import { cn } from '../lib/cn.js';
import { Badge } from './badge.js';
import { Icon } from './icon.js';
import { Input } from './input.js';

export interface SearchBarProps extends Omit<ComponentProps<typeof Input>, 'leading' | 'label'> {
  /** The accessible name. Visually hidden — the magnifier carries it visually. */
  label?: string;
  /** Keyboard hint chip, e.g. `⌘K`. Decorative; never the only way in. */
  shortcut?: ReactNode;
}

/**
 * The universal search field (feature map §5): products, places, groups, people.
 *
 * `type="search"` rather than `type="text"`, so browsers offer the clear
 * control and mobile keyboards show a Search key.
 *
 * The field sits in a `<search>` landmark, which gives a screen-reader user a
 * direct jump to it instead of tabbing through the whole header (WCAG 2.4.1).
 * The element carries the role implicitly and the a11y rule set requires it be
 * left implicit: `no-redundant-roles` rejects `role="search"` on `<search>`,
 * and `prefer-tag-over-role` rejects `role="search"` on a `<div>`.
 *
 * jsdom does not implement `<search>`, so the test run prints one React warning
 * about an unrecognised tag. That is a limitation of the test environment, not
 * of the markup — the element has been Baseline-available since late 2023 and
 * every browser JEIGER targets maps the landmark.
 *
 * The label is always present and always hidden: a magnifier icon is not an
 * accessible name, and a placeholder disappears the moment someone types.
 */
export function SearchBar({
  label = 'Search',
  shortcut,
  placeholder = 'Search products, places, groups, people…',
  className,
  ...props
}: SearchBarProps) {
  return (
    <search data-slot="search-bar" className={cn('block w-full', className)}>
      <Input
        type="search"
        aria-label={label}
        placeholder={placeholder}
        leading={<Icon name="search" className="size-4" />}
        trailing={
          shortcut ? (
            <Badge mono size="sm" aria-hidden="true">
              {shortcut}
            </Badge>
          ) : undefined
        }
        {...props}
      />
    </search>
  );
}
