import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { cn } from '../lib/cn.js';

/**
 * The container every JEIGER surface builds on: masonry product cards, event
 * summaries, business results, admin console panels.
 *
 * Four depths, from the imported design. They are not decoration — each one
 * says where the surface sits relative to the page:
 *
 * - `default` — a card on the page.
 * - `raised` — a card above other cards: a summary rail, an active panel.
 * - `glass` — a surface over content that must stay partly visible: a sticky
 *   bar, an overlay panel, a toast.
 * - `outline` — a boundary with no fill: a grouping that must not read as a
 *   separate plane.
 *
 * `CardTitle` renders an `<h3>` by default rather than a styled `<div>`, so a
 * screen reader gets a document outline from a grid of cards (WCAG 1.3.1).
 * Supply your own heading where the nesting level differs.
 */
export const cardVariants = cva('flex flex-col rounded-card text-foreground', {
  variants: {
    variant: {
      default: 'border border-border bg-surface inset-shadow-edge shadow-sm',
      raised: 'border border-border bg-surface-muted inset-shadow-edge shadow-md',
      glass: 'border border-border-strong bg-glass backdrop-blur-glass inset-shadow-edge shadow-lg',
      outline: 'border border-border-strong bg-transparent',
    },
    interactive: {
      true: 'cursor-pointer transition-shadow duration-(--dur-base) hover:shadow-lg motion-reduce:transition-none',
      false: '',
    },
  },
  defaultVariants: { variant: 'default', interactive: false },
});

export type CardProps = React.ComponentProps<'div'> & VariantProps<typeof cardVariants>;

export function Card({ className, variant, interactive, ...props }: CardProps) {
  return (
    <div
      data-slot="card"
      className={cn('gap-4', cardVariants({ variant, interactive }), className)}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-header"
      className={cn('flex flex-col gap-1.5 p-6 pb-0', className)}
      {...props}
    />
  );
}

export function CardTitle({ className, children, ...props }: React.ComponentProps<'h3'>) {
  return (
    // `children` is destructured and placed explicitly rather than spread, so
    // the a11y linter can see that this heading has content.
    <h3 data-slot="card-title" className={cn('type-title', className)} {...props}>
      {children}
    </h3>
  );
}

export function CardDescription({ className, ...props }: React.ComponentProps<'p'>) {
  return (
    <p
      data-slot="card-description"
      className={cn('type-body-sm text-foreground-muted', className)}
      {...props}
    />
  );
}

export function CardContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="card-content" className={cn('p-6 pt-0', className)} {...props} />;
}

export function CardFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-footer"
      className={cn('flex items-center gap-2 p-6 pt-0', className)}
      {...props}
    />
  );
}
