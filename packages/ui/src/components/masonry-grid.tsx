import type { CSSProperties, ComponentProps } from 'react';
import { cn } from '../lib/cn.js';
import { masonryDefaults, type MasonryColumns } from '../tokens.js';

export interface MasonryGridProps extends Omit<ComponentProps<'div'>, 'style'> {
  /**
   * Minimum column width. The browser fits as many columns as this allows, so
   * the feed reflows continuously instead of snapping at four breakpoints.
   * This is the imported system's own mechanism and the default.
   */
  colMin?: string;
  /**
   * A fixed column count, overriding `colMin`. Either a single number or the
   * responsive ladder. Supply this only when an administrator has configured
   * one (P23 `/admin/feed/rules`); leaving it undefined is the normal case.
   */
  columns?: number | Partial<MasonryColumns>;
  gap?: string;
}

/**
 * The Pinterest-style masonry container for the home feed (PDD §7, feature
 * map §6).
 *
 * CSS multi-column rather than a JavaScript packing library: it needs no
 * measurement pass, no resize observer and no layout thrash on an infinite
 * scroll, and it degrades to a single column with no script at all. The cost is
 * that items flow top-to-bottom within a column rather than left-to-right,
 * which matters for a *ranked* list — the JEIGER feed is a deterministic
 * shuffle seeded per region per day (PDD §7), so reading order is not a
 * ranking claim and column flow is fine.
 *
 * ## Why the column counts arrive as CSS custom properties
 *
 * Feature map §6 puts "column/breakpoint config" under Super Admin. Writing
 * `lg:columns-4` into this component would bake that decision into the bundle.
 * Instead the values land on the element as `--masonry-*` and the media queries
 * read them, so the admin surface can change the ladder at runtime without a
 * rebuild — and the defaults in `tokens.ts` apply until it does.
 */
export function MasonryGrid({
  className,
  colMin,
  columns,
  gap,
  children,
  ...props
}: MasonryGridProps) {
  const ladder =
    typeof columns === 'number'
      ? { sm: columns, md: columns, lg: columns, xl: columns }
      : { ...masonryDefaults.columns, ...columns };

  // Not styling — these are the token values themselves, handed to the
  // stylesheet. The rules that consume them live in `styles/tokens.css`.
  const vars = {
    '--masonry-col-min': colMin ?? masonryDefaults.colMin,
    '--masonry-gap': gap ?? masonryDefaults.gap,
    ...(columns === undefined
      ? {}
      : {
          '--masonry-columns-sm': String(ladder.sm),
          '--masonry-columns-md': String(ladder.md),
          '--masonry-columns-lg': String(ladder.lg),
          '--masonry-columns-xl': String(ladder.xl),
        }),
  } as CSSProperties;

  return (
    <div
      data-slot="masonry-grid"
      data-fixed-columns={columns === undefined ? undefined : ''}
      className={cn('jg-masonry', className)}
      style={vars}
      {...props}
    >
      {children}
    </div>
  );
}

/**
 * One cell. Multi-column layout breaks a child across a column boundary unless
 * it is told not to, which would tear a product card in half.
 */
export function MasonryItem({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="masonry-item" className={cn('jg-masonry-item', className)} {...props} />;
}
