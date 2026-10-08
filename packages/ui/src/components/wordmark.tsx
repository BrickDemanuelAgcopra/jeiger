import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { cn } from '../lib/cn.js';

const wordmarkVariants = cva('inline-flex items-center gap-2', {
  variants: {
    size: {
      sm: 'text-lg gap-1.5',
      md: 'text-xl gap-2',
      lg: 'text-2xl gap-2.5',
    },
  },
  defaultVariants: { size: 'md' },
});

const tileVariants = cva(
  [
    'grid aspect-square place-items-center rounded-sm',
    'font-display font-black leading-none tracking-monogram',
    'inset-shadow-edge shadow-sm',
  ],
  {
    variants: {
      size: { sm: 'w-5 text-sm', md: 'w-6 text-lg', lg: 'w-8 text-xl' },
      tone: {
        default: 'bg-brand text-brand-foreground',
        inverse: 'bg-bone text-regolith-0',
      },
    },
    defaultVariants: { size: 'md', tone: 'default' },
  },
);

export interface WordmarkProps
  extends React.ComponentProps<'span'>, VariantProps<typeof wordmarkVariants> {
  tone?: 'default' | 'inverse';
  /** `mark` renders the monogram tile alone — for a collapsed sidebar or a favicon slot. */
  variant?: 'full' | 'mark';
  /**
   * The name drawn, `JEIGER` by default — a white-label brand's site name
   * (`site.name`, TASK-107g). The tile shows its first letter or digit.
   */
  name?: string;
}

function monogram(name: string): string {
  const [first] = name.trim().match(/[\p{L}\p{N}]/u) ?? [];
  return (first ?? 'J').toLocaleUpperCase();
}

/**
 * The JEIGER wordmark: a monogram tile plus a Sora type treatment.
 *
 * No logo asset exists yet, so this *is* the logo. It renders as text rather
 * than an image so it inherits the theme, scales with zoom and stays legible to
 * a screen reader — the tile is `aria-hidden` because "J" adjacent to "JEIGER"
 * would otherwise be announced twice.
 *
 * Feature map §38 lists logo and brand colour as Central Settings; an admin
 * override of `--jeiger-brand` restyles the tile with no rebuild, and a real
 * logo asset replaces this component rather than being configured into it.
 */
export function Wordmark({
  className,
  size,
  tone = 'default',
  variant = 'full',
  name = 'JEIGER',
  ...props
}: WordmarkProps) {
  return (
    <span data-slot="wordmark" className={cn(wordmarkVariants({ size }), className)} {...props}>
      <span aria-hidden="true" className={tileVariants({ size, tone })}>
        {monogram(name)}
      </span>
      {variant === 'full' ? (
        <span
          className={cn(
            'font-display font-black tracking-wordmark',
            tone === 'inverse' ? 'text-bone' : 'text-foreground',
          )}
        >
          {name}
        </span>
      ) : (
        <span className="sr-only">{name}</span>
      )}
    </span>
  );
}
