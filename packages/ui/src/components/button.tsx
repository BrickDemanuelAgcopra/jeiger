import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { cn } from '../lib/cn.js';
import { glassControl, glassRim } from '../lib/glass.js';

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
 *
 * **Every variant but `link` is liquid glass** (ADR-012 §6 Glass v2 and
 * Liquid glass v3, owner 2026-10-21): the kit's `glassControl` plate — lens,
 * specular rim — with the variant's own fill, outline, rim and inner light.
 * No variant carries a backdrop filter (TASK-117u4): a control sits in the
 * page's flow, and a backdrop layer per button starved Linux WebKit of frames. Nothing on the plate filters or displaces the label, and no state
 * scales it beyond the press (`--press-scale`, 1 under reduced motion). The
 * primary is the ember action colour as a translucent plate (`glass-brand`)
 * with the ember rim and inner light and a warm drop (`shadow-glass-ember`);
 * hovering makes it more opaque and pressing makes it solid, so the state
 * reads as the plate filling in. `uv` is the same in UV. The neutral variants
 * are the control fill (`glass-control`) with the `glass-border` outline and
 * the warm neutral rim; `ghost` is the same over half the fill. Every label's
 * contrast on its plate, rest / hover / pressed, is computed in
 * `docs/evidence/task-117u-glass-final/contrast.mjs` (gated by `@jeiger/config`'s
 * `test/glass-contrast.test.ts`).
 */
/** The neutral glass plate: the outline, a foreground label, a fuller fill and a brighter rim on hover. */
const GLASS_NEUTRAL = `${glassControl} border-glass-border text-foreground inset-shadow-glass hover:border-foreground/30 hover:bg-surface-muted/60`;

export const buttonVariants = cva(
  [
    'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-button',
    'font-body font-semibold tracking-tight',
    'transition-[transform,background-color,border-color,box-shadow] duration-(--dur-fast) ease-out',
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
        primary: `${glassControl} ${glassRim.brand} border-glass-brand-border bg-glass-brand text-brand-foreground inset-shadow-glass-brand shadow-glass-ember hover:bg-brand/90 hover:border-brand-hover active:bg-brand`,
        /** UV — Date Mode, AI and anything the system itself is doing. */
        uv: `${glassControl} ${glassRim.uv} border-uv-hover/60 bg-uv/85 text-uv-foreground inset-shadow-glass-uv shadow-glass-uv hover:bg-uv/95 hover:border-uv-hover active:bg-uv`,
        secondary: `${GLASS_NEUTRAL} bg-glass-control shadow-sm`,
        ghost: `${GLASS_NEUTRAL} bg-glass-control/50`,
        outline: `${GLASS_NEUTRAL} bg-glass-control`,
        danger: `${glassControl} ${glassRim.danger} border-danger/60 bg-glass-danger text-danger-foreground inset-shadow-glass shadow-sm hover:border-danger`,
        /** Sits on a photograph or a glass bar. */
        glass: `${GLASS_NEUTRAL} bg-glass-control shadow-sm`,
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
