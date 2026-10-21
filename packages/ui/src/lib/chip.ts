/**
 * The glass chip (ADR-012 §6, owner 2026-10-21: "Roll this out and implement
 * in all the pages of web and mobile versions").
 *
 * One look for every small pill a reader picks from: the kit's `Tag` filter
 * chip, and the apps' navigation chips — a list switcher (`aria-current`), a
 * sort row, a page's section tabs. Resting, a chip is the neutral glass plate
 * (`glassControl` with the control fill, the outline and the warm rim, its
 * lens in the top half so it is gone by 25% of the height, above the label);
 * selected, it inverts to a solid `foreground` pill, the decision `Tag` always
 * made: at chip size a tint does not read as "on", and inversion holds in both
 * themes. `material: 'solid'` keeps the pre-glass solid chip for the one place
 * that needs it (a removable `Tag`, whose × shares the pill's border run).
 *
 * `sidebarLinkVariants` is the same plate for a console sidebar's rows: only
 * the current page is a glass pill, so a 200-row tree does not paint 200 blurs.
 *
 * A plain module without `'use client'`, so a Server Component can compose the
 * classes (a helper exported from a client module is a client reference there).
 */

import { cva, type VariantProps } from 'class-variance-authority';
import { glassControl } from './glass.js';

/** The neutral glass plate a resting chip or a current sidebar row stands on. */
const GLASS_CHIP = `${glassControl} bg-size-[100%_50%] border-glass-border bg-glass-control text-foreground inset-shadow-glass`;

export const chipVariants = cva(
  [
    'inline-flex items-center gap-1.5 rounded-pill border whitespace-nowrap',
    'font-body font-medium transition-[background-color,border-color,color] duration-(--dur-fast)',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
    'motion-reduce:transition-none',
  ],
  {
    variants: {
      size: {
        sm: 'h-7 px-2.5 text-xs [&_svg]:size-3.5',
        md: 'h-8.5 px-3.5 text-sm [&_svg]:size-4',
      },
      selected: {
        true: 'border-foreground bg-foreground text-foreground-inverse',
        false: '',
      },
      material: { glass: '', solid: '' },
    },
    compoundVariants: [
      {
        selected: false,
        material: 'glass',
        className: `${GLASS_CHIP} hover:border-foreground/30 hover:bg-surface-muted/60`,
      },
      {
        selected: false,
        material: 'solid',
        className: 'border-border bg-surface-muted text-foreground hover:bg-surface-sunken',
      },
    ],
    defaultVariants: { size: 'md', selected: false, material: 'glass' },
  },
);

export type ChipVariantProps = VariantProps<typeof chipVariants>;

export const sidebarLinkVariants = cva(
  [
    'flex items-center justify-between gap-2 rounded-pill border px-3 py-1.5 text-sm',
    'transition-[background-color,border-color,color] duration-(--dur-fast) motion-reduce:transition-none',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
  ],
  {
    variants: {
      current: {
        true: `${GLASS_CHIP} font-medium`,
        false:
          'border-transparent text-foreground-muted hover:bg-surface-muted/60 hover:text-foreground',
      },
    },
    defaultVariants: { current: false },
  },
);
