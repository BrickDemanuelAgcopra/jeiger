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
 *
 * Buttons are pills (`rounded-button` → `--radius-pill`), which is the imported
 * system's most recognisable shape decision. The radius comes from the token so
 * a Super Admin radius override reaches every button at once.
 */
export const buttonVariants = cva(
  [
    'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-button',
    'font-body font-semibold tracking-tight',
    'transition-[transform,background-color,box-shadow] duration-(--dur-fast) ease-out',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
    'disabled:pointer-events-none disabled:opacity-(--opacity-disabled)',
    '[&_svg]:pointer-events-none [&_svg]:shrink-0',
    'not-disabled:hover:-translate-y-px not-disabled:active:scale-(--press-scale)',
    'motion-reduce:transition-none motion-reduce:hover:transform-none',
  ],
  {
    variants: {
      variant: {
        /** Ember — the action colour. One primary per view. */
        primary:
          'bg-brand text-brand-foreground hover:bg-brand-hover active:bg-brand-press inset-shadow-edge shadow-sm',
        /** UV — Date Mode, AI and anything the system itself is doing. */
        uv: 'bg-uv text-uv-foreground hover:bg-uv-hover inset-shadow-edge shadow-sm',
        secondary:
          'border border-border bg-surface-muted text-foreground hover:bg-surface-sunken inset-shadow-edge',
        ghost: 'border border-transparent text-foreground hover:bg-surface-muted',
        outline: 'border border-border-strong text-foreground hover:bg-surface-muted',
        danger: 'bg-danger text-danger-foreground hover:bg-danger/90',
        /** Sits on a photograph or a glass bar without a solid plate behind it. */
        glass:
          'border border-border-strong bg-glass text-foreground backdrop-blur-glass hover:bg-surface-muted',
        link: 'text-link underline-offset-4 hover:text-link-hover hover:underline',
      },
      size: {
        sm: 'h-8 px-3.5 text-sm [&_svg]:size-4',
        md: 'h-10 px-4.5 text-sm [&_svg]:size-4',
        lg: 'h-12 px-5.5 text-md [&_svg]:size-4.5',
        xl: 'h-14 px-7 text-lg [&_svg]:size-5',
        /** Square. Prefer `IconButton`, which requires an accessible name. */
        icon: 'size-10 [&_svg]:size-4',
      },
      fullWidth: { true: 'w-full', false: '' },
    },
    defaultVariants: {
      variant: 'primary',
      size: 'md',
      fullWidth: false,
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
  iconLeft?: React.ReactNode;
  iconRight?: React.ReactNode;
  /**
   * Show a spinner in place of `iconLeft` and disable the button.
   *
   * `aria-busy` and a visually-hidden "Loading" carry the state to a screen
   * reader; a spinning ring alone announces nothing (WCAG 4.1.3).
   */
  loading?: boolean;
}

export function Button({
  className,
  variant,
  size,
  fullWidth,
  asChild = false,
  iconLeft,
  iconRight,
  loading = false,
  disabled,
  children,
  ...props
}: ButtonProps) {
  const Component = asChild ? Slot : 'button';

  // `asChild` forwards to a single child element, so the icon slots — which
  // would add siblings — do not apply.
  const content = asChild ? (
    children
  ) : (
    <>
      {loading ? (
        <>
          <span aria-hidden="true" className="jg-spinner size-3.5" />
          <span className="sr-only">Loading</span>
        </>
      ) : (
        iconLeft
      )}
      {children}
      {iconRight}
    </>
  );

  return (
    <Component
      data-slot="button"
      aria-busy={loading || undefined}
      disabled={asChild ? undefined : disabled || loading}
      className={cn(buttonVariants({ variant, size, fullWidth }), className)}
      {...props}
    >
      {content}
    </Component>
  );
}
