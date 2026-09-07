'use client';

import { cva, type VariantProps } from 'class-variance-authority';
import type { ReactNode } from 'react';
import { Toaster as SonnerToaster, toast, type ToasterProps } from 'sonner';
import { cn } from '../lib/cn.js';
import { Icon } from './icon.js';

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
            'group flex items-center gap-3 rounded-lg border border-border-strong bg-glass backdrop-blur-glass p-3.5 text-foreground inset-shadow-edge shadow-lg',
          description: 'type-caption text-foreground-muted',
          actionButton:
            'rounded-button bg-brand px-3 py-1.5 text-sm font-semibold text-brand-foreground',
          cancelButton:
            'rounded-button bg-surface-muted px-3 py-1.5 text-sm font-semibold text-foreground-muted',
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

const toneDotVariants = cva('size-2 rounded-full', {
  variants: {
    tone: {
      neutral: 'bg-foreground-muted',
      ember: 'bg-brand shadow-glow-ember',
      uv: 'bg-uv shadow-glow-uv',
      success: 'bg-success',
      warning: 'bg-warning',
      danger: 'bg-danger',
    },
  },
  defaultVariants: { tone: 'neutral' },
});

export interface NotificationToastProps extends VariantProps<typeof toneDotVariants> {
  title?: ReactNode;
  message?: ReactNode;
  /** Replaces the tone dot. */
  icon?: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  className?: string;
}

/**
 * The imported design's glass toast, as a presentational surface.
 *
 * Separate from `Toaster` on purpose: this is the *look*, and `toast.custom`
 * below is the *behaviour*. Keeping them apart means the surface can be
 * rendered inline — in a Storybook story, in a static invitation page with no
 * toaster mounted — without pulling in a live region.
 *
 * `<output>` rather than a `div` with a role: `output` carries an implicit
 * `role="status"`, which announces politely once the reader finishes its
 * current utterance. `alert` would interrupt, and these are completions, not
 * emergencies.
 */
export function NotificationToast({
  title,
  message,
  tone,
  icon,
  action,
  onDismiss,
  className,
}: NotificationToastProps) {
  return (
    <output
      data-slot="notification-toast"
      className={cn(
        'flex w-90 max-w-full items-start gap-3 rounded-lg border border-border-strong',
        'bg-glass p-3.5 text-foreground backdrop-blur-glass',
        'inset-shadow-edge shadow-lg animate-fade-up motion-reduce:animate-none',
        className,
      )}
    >
      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-surface-muted">
        {icon ?? <span aria-hidden="true" className={toneDotVariants({ tone })} />}
      </span>

      <div className="grid min-w-0 flex-1 gap-0.5">
        {title ? <p className="type-body-sm font-semibold">{title}</p> : null}
        {message ? <p className="type-caption text-foreground-muted">{message}</p> : null}
        {action ? <div className="mt-1.5">{action}</div> : null}
      </div>

      {onDismiss ? (
        <button
          type="button"
          aria-label="Dismiss notification"
          onClick={onDismiss}
          className={cn(
            'shrink-0 rounded-sm p-0.5 text-foreground-subtle hover:text-foreground',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          )}
        >
          <Icon name="x" className="size-4" />
        </button>
      ) : null}
    </output>
  );
}

/**
 * Show a `NotificationToast` through the live `Toaster`.
 *
 * Sonner owns the queue, the timers and the `aria-live` region; this only
 * supplies the surface, so the two never drift apart.
 */
export function notify(props: Omit<NotificationToastProps, 'onDismiss'>) {
  return toast.custom((id) => <NotificationToast {...props} onDismiss={() => toast.dismiss(id)} />);
}

export { toast };
export type { ToasterProps };
