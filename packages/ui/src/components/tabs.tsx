'use client';

import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { cn } from '../lib/cn.js';
import { glassControl } from '../lib/glass.js';

/**
 * Tabs, on Radix — which implements the WAI-ARIA tabs pattern: roving
 * `tabindex`, arrow-key navigation between tabs, and the `aria-controls` /
 * `aria-labelledby` pairing between a trigger and its panel.
 *
 * Two shapes, from the imported design:
 *
 * - **`segmented`** — a pill switcher for a small, mutually-exclusive choice
 *   that changes what the *same* panel shows: Meetup Event / Date Event,
 *   Share % / Date / Venue on a counter-proposal.
 * - **`underline`** — page-level sections with optional counts: the dating
 *   Discover/Liked-You split, dashboard modules, admin queues.
 *
 * `TabsList` takes an `aria-label` in every use: a tab list with no name is
 * announced as an anonymous group of buttons (WCAG 1.3.1).
 */
export const Tabs = TabsPrimitive.Root;

const tabsListVariants = cva('inline-flex items-center', {
  variants: {
    variant: {
      /* Liquid glass (ADR-012 §6): the switcher is the neutral glass plate, its
       * lens in the top half (gone by 25% of the height, above the labels). */
      segmented: `${glassControl} bg-size-[100%_50%] gap-0.5 rounded-pill border-glass-border bg-glass-control p-1 inset-shadow-glass`,
      underline: 'w-full justify-start gap-6 border-b border-border',
    },
    size: { sm: '', md: '' },
  },
  defaultVariants: { variant: 'segmented', size: 'md' },
});

const tabsTriggerVariants = cva(
  [
    'relative inline-flex items-center justify-center gap-1.5 whitespace-nowrap',
    'font-body font-semibold transition-colors duration-(--dur-fast)',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
    'disabled:pointer-events-none disabled:opacity-(--opacity-disabled)',
    'motion-reduce:transition-none',
  ],
  {
    variants: {
      variant: {
        // Selected inverts rather than tints — the same decision `Tag` makes,
        // and for the same reason: at this size a tint does not read as "on".
        segmented: [
          'rounded-pill text-foreground-muted',
          'data-[state=active]:bg-foreground data-[state=active]:text-foreground-inverse',
        ],
        underline: [
          'text-foreground-subtle data-[state=active]:text-foreground',
          // The indicator is a pseudo-element so it can overlap the list's
          // bottom border instead of shifting the row when it appears.
          'after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:rounded-xs',
          'after:bg-transparent data-[state=active]:after:bg-brand',
        ],
      },
      size: { sm: 'text-xs', md: 'text-sm' },
    },
    compoundVariants: [
      { variant: 'segmented', size: 'sm', className: 'h-7 px-4' },
      { variant: 'segmented', size: 'md', className: 'h-8.5 px-4' },
      { variant: 'underline', size: 'sm', className: 'h-9' },
      { variant: 'underline', size: 'md', className: 'h-10' },
    ],
    defaultVariants: { variant: 'segmented', size: 'md' },
  },
);

export type TabsListProps = React.ComponentProps<typeof TabsPrimitive.List> &
  VariantProps<typeof tabsListVariants>;

export function TabsList({ className, variant, size, ...props }: TabsListProps) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn(tabsListVariants({ variant, size }), className)}
      {...props}
    />
  );
}

export type TabsTriggerProps = React.ComponentProps<typeof TabsPrimitive.Trigger> &
  VariantProps<typeof tabsTriggerVariants> & {
    /** A count chip, e.g. the number of items in a moderation queue. */
    count?: number;
  };

export function TabsTrigger({
  className,
  variant,
  size,
  count,
  children,
  ...props
}: TabsTriggerProps) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(tabsTriggerVariants({ variant, size }), className)}
      {...props}
    >
      {children}
      {count === undefined ? null : (
        <span className="type-label rounded-xs bg-surface-muted px-1.5 py-1 text-foreground-muted">
          {count}
        </span>
      )}
    </TabsPrimitive.Trigger>
  );
}

export function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn(
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        className,
      )}
      {...props}
    />
  );
}
