import type * as React from 'react';
import { cn } from '../lib/cn.js';

/**
 * Loading placeholder for the masonry feed, search results and dashboard
 * tables.
 *
 * A skeleton is announced once, as a status, and never as a grid of empty
 * boxes. So `label` produces `role="status"` with visually-hidden text, and
 * `label={null}` marks the element `aria-hidden` for the common case where a
 * container already announces the loading state — a page of thirty skeleton
 * cards must not announce thirty times (WCAG 4.1.3).
 */
export interface SkeletonProps extends React.ComponentProps<'div'> {
  label?: string | null;
}

export function Skeleton({ className, label = 'Loading', ...props }: SkeletonProps) {
  const decorative = label === null;
  return (
    <div
      data-slot="skeleton"
      role={decorative ? undefined : 'status'}
      aria-hidden={decorative ? 'true' : undefined}
      aria-busy={decorative ? undefined : 'true'}
      className={cn(
        'animate-pulse-soft rounded-card bg-surface-muted motion-reduce:animate-none',
        className,
      )}
      {...props}
    >
      {decorative ? null : <span className="sr-only">{label}</span>}
    </div>
  );
}
