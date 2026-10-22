import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { cn } from '../lib/cn.js';
import { glassControl, glassRim } from '../lib/glass.js';

const GLASS_NEUTRAL = `${glassControl} border-glass-border text-foreground inset-shadow-glass hover:border-foreground/30 hover:bg-surface-muted/60`;

export const iconButtonVariants = cva(
  [
    'relative inline-grid place-items-center rounded-full',
    'transition-[transform,background-color,border-color,box-shadow] duration-(--dur-fast) ease-out',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
    'disabled:pointer-events-none disabled:opacity-(--opacity-disabled)',
    // WCAG 2.1 AA 2.5.5: the visual circle may be 32px, but the *target* must
    // reach 44px. A pseudo-element grows the hit area without moving the icon
    // or disturbing the layout around it.
    'after:absolute after:left-1/2 after:top-1/2 after:-translate-x-1/2 after:-translate-y-1/2',
    'after:size-(--control-hit-target) after:content-[""]',
    'not-disabled:hover:-translate-y-px not-disabled:hover:scale-104',
    'motion-reduce:transition-none motion-reduce:hover:transform-none',
  ],
  {
    variants: {
      variant: {
        /* Liquid glass, like `Button` (ADR-012 §6): the kit's `glassControl`
         * plate with each variant's fill, outline, rim and inner light, and no
         * backdrop filter (TASK-117u4). A circle, so the rim's top-left light
         * runs round it. */
        secondary: `${GLASS_NEUTRAL} bg-glass-control shadow-sm`,
        ghost: `${GLASS_NEUTRAL} bg-glass-control/50`,
        glass: `${GLASS_NEUTRAL} bg-glass-control shadow-sm`,
        primary: `${glassControl} ${glassRim.brand} border-glass-brand-border bg-glass-brand text-brand-foreground inset-shadow-glass-brand shadow-glass-ember hover:bg-brand/90 hover:border-brand-hover`,
        uv: `${glassControl} ${glassRim.uv} border-uv-hover/60 bg-uv/85 text-uv-foreground inset-shadow-glass-uv shadow-glass-uv hover:bg-uv/95 hover:border-uv-hover`,
      },
      size: {
        sm: 'size-8 [&_svg]:size-4',
        md: 'size-10 [&_svg]:size-4.5',
        lg: 'size-12 [&_svg]:size-5.5',
      },
      /** A toggled-on control tints toward the action colour. */
      active: { true: '', false: '' },
    },
    compoundVariants: [
      { variant: 'secondary', active: true, className: 'text-brand' },
      { variant: 'ghost', active: true, className: 'text-brand' },
      { variant: 'glass', active: true, className: 'text-brand' },
    ],
    defaultVariants: { variant: 'secondary', size: 'md', active: false },
  },
);

export interface IconButtonProps
  extends
    Omit<React.ComponentProps<'button'>, 'children'>,
    Omit<VariantProps<typeof iconButtonVariants>, 'active'> {
  /**
   * The accessible name. Required, not optional: an icon-only control with no
   * name is unusable with a screen reader (WCAG 4.1.2), and every action in the
   * masonry feed is icon-only.
   */
  label: string;
  /** Reflected as `aria-pressed`, so a toggle announces its state. */
  active?: boolean;
  children: React.ReactNode;
  asChild?: boolean;
}

/**
 * A round, icon-only control: header actions, card overlays, row affordances.
 *
 * `title` mirrors `label` so the name is also available as a pointer tooltip,
 * which the imported design relies on for the Share / Visit Site / More trio.
 */
export function IconButton({
  className,
  variant,
  size,
  label,
  active,
  asChild = false,
  children,
  ...props
}: IconButtonProps) {
  const Component = asChild ? Slot : 'button';
  return (
    <Component
      data-slot="icon-button"
      type={asChild ? undefined : 'button'}
      aria-label={label}
      aria-pressed={active === undefined ? undefined : active}
      title={label}
      className={cn(iconButtonVariants({ variant, size, active: active ?? false }), className)}
      {...props}
    >
      {children}
    </Component>
  );
}
