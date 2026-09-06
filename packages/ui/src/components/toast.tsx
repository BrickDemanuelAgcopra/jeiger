'use client';

import { Toaster as SonnerToaster, toast, type ToasterProps } from 'sonner';
import { cn } from '../lib/cn.js';

/**
 * Transient notifications — "invitation sent", "counter-proposal received",
 * "your RPS cycle closes in 10 minutes".
 *
 * Sonner renders into an `aria-live` region and pauses its timers on hover and
 * on focus, which is what WCAG 2.2.1 needs from a message that disappears on
 * its own. Toasts are styled through `--jeiger-*`-backed tokens rather than
 * Sonner's own theme variables so they follow a region's brand override.
 *
 * A toast is never the only place a result appears: PDD §12's notification
 * engine owns anything the user must be able to find again.
 */
export function Toaster({ className, toastOptions, ...props }: ToasterProps) {
  return (
    <SonnerToaster
      data-slot="toaster"
      className={cn('toaster group', className)}
      toastOptions={{
        ...toastOptions,
        classNames: {
          toast:
            'group flex items-center gap-3 rounded-card border border-border bg-surface p-4 text-foreground shadow-lg',
          description: 'text-sm text-foreground-muted',
          actionButton:
            'rounded-card bg-brand px-3 py-1.5 text-sm font-medium text-brand-foreground',
          cancelButton:
            'rounded-card bg-surface-muted px-3 py-1.5 text-sm font-medium text-foreground-muted',
          error: 'border-danger/40',
          success: 'border-success/40',
          warning: 'border-warning/40',
          info: 'border-info/40',
          ...toastOptions?.classNames,
        },
      }}
      {...props}
    />
  );
}

export { toast };
export type { ToasterProps };
