import type * as React from 'react';
import { cn } from '../lib/cn.js';

/**
 * The container every JEIGER surface builds on: masonry product cards, event
 * summaries, business results, admin console panels.
 *
 * `CardTitle` renders an `<h3>` by default rather than a styled `<div>`, so a
 * screen reader gets a document outline from a grid of cards (WCAG 1.3.1).
 * Pass `asChild`-style overrides by supplying your own heading where the
 * nesting level differs.
 */
export function Card({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card"
      className={cn(
        'flex flex-col gap-4 rounded-card border border-border bg-surface text-foreground shadow-sm',
        className,
      )}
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
    <h3
      data-slot="card-title"
      className={cn('text-base leading-none font-semibold', className)}
      {...props}
    >
      {children}
    </h3>
  );
}

export function CardDescription({ className, ...props }: React.ComponentProps<'p'>) {
  return (
    <p
      data-slot="card-description"
      className={cn('text-sm text-foreground-muted', className)}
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
