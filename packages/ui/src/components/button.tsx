import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { cn } from '../lib/cn.js';

/**
 * Variants are data, not conditionals at the call site.
 *
 * The focus ring is on `focus-visible`, never `focus`, and is never removed:
 * WCAG 2.1 AA 2.4.7 requires a visible focus indicator, and every card action
 * in the masonry feed is reachable by keyboard.
 */
export const buttonVariants = cva(
  [
    'inline-flex items-center justify-center gap-2 whitespace-nowrap',
    'text-sm font-medium transition-colors',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
    'disabled:pointer-events-none disabled:opacity-50',
    '[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
  ],
  {
    variants: {
      variant: {
        primary: 'bg-brand text-brand-foreground hover:bg-brand/90',
        secondary: 'bg-surface-muted text-foreground hover:bg-accent',
        outline:
          'border border-input bg-surface text-foreground hover:bg-accent hover:text-accent-foreground',
        ghost: 'text-foreground hover:bg-accent hover:text-accent-foreground',
        danger: 'bg-danger text-danger-foreground hover:bg-danger/90',
        link: 'text-brand underline-offset-4 hover:underline',
      },
      size: {
        sm: 'h-8 rounded-card px-3',
        md: 'h-10 rounded-card px-4',
        lg: 'h-12 rounded-card px-6 text-base',
        icon: 'size-10 rounded-card',
      },
    },
    defaultVariants: {
      variant: 'primary',
      size: 'md',
    },
  },
);

export interface ButtonProps
  extends React.ComponentProps<'button'>, VariantProps<typeof buttonVariants> {
  /**
   * Render the child element instead of a `<button>`, keeping the styles.
   *
   * This is how a link gets button styling without becoming a `<button>` that
   * navigates — which would break the keyboard and screen-reader contract for
   * "this goes somewhere" versus "this does something".
   */
  asChild?: boolean;
}

export function Button({ className, variant, size, asChild = false, ...props }: ButtonProps) {
  const Component = asChild ? Slot : 'button';
  return (
    <Component
      data-slot="button"
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}
