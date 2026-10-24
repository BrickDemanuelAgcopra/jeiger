import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { cn } from '../lib/cn.js';
import { glassControl } from '../lib/glass.js';
import { EVENT_STATE_LABELS, type EventState } from '@jeiger/contracts';

const badgeVariants = cva(
  ['inline-flex items-center gap-1.5 justify-self-start rounded-pill whitespace-nowrap'],
  {
    variants: {
      tone: {
        neutral: 'bg-surface-muted text-foreground-muted',
        ember: 'bg-brand-soft text-brand',
        uv: 'bg-uv-soft text-uv',
        success: 'bg-success-soft text-success',
        warning: 'bg-warning-soft text-warning',
        danger: 'bg-danger-soft text-danger',
        solid: 'bg-brand text-brand-foreground',
        /* The lens in the top half, gone by 25% of the height, where a badge's glyphs start. */
        glass: `${glassControl} bg-size-[100%_50%] border-glass-border bg-glass-control text-foreground inset-shadow-glass`,
        /** Event-state pills read on a neutral chip; the dot carries the colour. */
        state: 'bg-surface-muted text-foreground',
      },
      size: {
        sm: 'h-5 px-2',
        md: 'h-6 px-2.5',
      },
      /** Uppercase mono — the "telemetry" voice used for counts and metadata. */
      mono: { true: 'type-label', false: 'font-body font-semibold' },
    },
    compoundVariants: [
      { mono: false, size: 'sm', className: 'text-2xs' },
      { mono: false, size: 'md', className: 'text-xs' },
    ],
    defaultVariants: { tone: 'neutral', size: 'md', mono: false },
  },
);

const dotVariants = cva('size-1.5 rounded-full', {
  variants: {
    state: {
      Draft: 'bg-state-draft',
      Sent: 'bg-state-sent shadow-glow-uv',
      PartiallyAccepted: 'bg-state-partial',
      Confirmed: 'bg-state-confirmed',
      Cancelled: 'bg-state-cancelled',
      Expired: 'bg-state-expired',
      none: 'bg-current',
    },
  },
  defaultVariants: { state: 'none' },
});

export interface BadgeProps
  extends React.ComponentProps<'span'>, Omit<VariantProps<typeof badgeVariants>, 'tone'> {
  tone?: 'neutral' | 'ember' | 'uv' | 'success' | 'warning' | 'danger' | 'solid' | 'glass';
  /**
   * Render an event state: a coloured dot plus the state's own label. Overrides
   * `tone`, because a state is not a decorative colour choice.
   */
  state?: EventState;
  /** Show a leading dot on a non-state badge. */
  dot?: boolean;
}

/**
 * A status pill.
 *
 * Two jobs in one component, deliberately: generic labels (`tone`) and the
 * six-state event machine (`state`). Keeping them together means a state badge
 * cannot be built out of the wrong colour by hand.
 *
 * The dot is decorative — the label beside it carries the meaning, so colour is
 * never the only channel (WCAG 1.4.1 Use of Colour).
 */
export function Badge({ className, tone, size, mono, state, dot, children, ...props }: BadgeProps) {
  const content = children ?? (state ? EVENT_STATE_LABELS[state] : null);
  return (
    <span
      data-slot="badge"
      data-state={state}
      className={cn(badgeVariants({ tone: state ? 'state' : tone, size, mono }), className)}
      {...props}
    >
      {(dot ?? state !== undefined) && (
        <span aria-hidden="true" className={dotVariants({ state: state ?? 'none' })} />
      )}
      {content}
    </span>
  );
}
