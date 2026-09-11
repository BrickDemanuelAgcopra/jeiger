import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.js';
import { Icon } from './icon.js';

export interface RatingStarsProps extends Omit<ComponentProps<'span'>, 'children'> {
  /** The rating, on the scale `max` names. `null` renders "no rating yet". */
  value: number | null;
  /** How many reviews it is an average of. Omitted renders no count. */
  count?: number;
  /**
   * The top of the scale. `REV-1` is five stars by default and
   * `review.rating_scale_max` is a config row — so a surface that has read it
   * passes it, and a surface that has not gets `DEFAULT_RATING_SCALE_MAX`.
   */
  max?: number;
  size?: 'sm' | 'md';
  /** Copy for the empty state. Translated by the caller. */
  emptyLabel?: string;
  /**
   * How the value is read aloud, as a template with `{value}`, `{max}` and
   * `{count}`. The default is English; a localised surface passes its own.
   */
  label?: string;
}

/** `REV-1`'s default. Mirrors `DEFAULT_RATING_SCALE_MAX` in `@jeiger/contracts`. */
const DEFAULT_MAX = 5;

/**
 * A star rating, for reading (feature map §9, §16).
 *
 * Used by the business result card, the detail header, a review and the
 * aggregate line under a product. One component rather than four inline star
 * rows, because the accessible rendering is the part that keeps getting
 * dropped and it is the part that matters:
 *
 * - **the stars are `aria-hidden`** and a single sentence carries the value.
 *   Five separate star glyphs announce as five images, or as nothing, and a
 *   `role="img"` per star is five announcements of "star" in a row.
 * - **the numeral is visible too.** A star row conveys nothing to somebody who
 *   cannot distinguish the fill, which is a contrast question rather than a
 *   screen-reader one (WCAG 1.4.1 — colour is not the only means).
 * - **a half star is drawn by clipping, not by a second glyph**, so `4.6`
 *   renders as `4.6` rather than as a rounded `5` that disagrees with the
 *   number printed beside it.
 *
 * `null` is not zero. `REV-1` hides an aggregate below
 * `review.min_reviews_for_display`, and `VisibleAggregateSchema` answers that
 * as `rating: null` with an honest `reviewCount` — so "not enough reviews yet"
 * has to be renderable, and it is not "zero stars".
 */
export function RatingStars({
  value,
  count,
  max = DEFAULT_MAX,
  size = 'md',
  emptyLabel = 'No rating yet',
  label = '{value} out of {max}',
  className,
  ...props
}: RatingStarsProps) {
  const glyph = size === 'sm' ? 'size-3.5' : 'size-4';

  if (value === null) {
    return (
      <span
        data-slot="rating-stars"
        className={cn('type-caption text-foreground-muted', className)}
        {...props}
      >
        {emptyLabel}
        {count === undefined || count === 0 ? null : ` (${count})`}
      </span>
    );
  }

  const clamped = Math.min(Math.max(value, 0), max);
  const spoken = label.replace('{value}', clamped.toFixed(1)).replace('{max}', String(max));

  return (
    <span
      data-slot="rating-stars"
      className={cn('type-caption inline-flex items-center gap-1 text-foreground-muted', className)}
      {...props}
    >
      {/* One decorative row; the sentence below is what is announced. */}
      <span aria-hidden="true" className="inline-flex">
        {Array.from({ length: max }, (_, index) => (
          <StarGlyph key={index} fill={clamped - index} className={glyph} />
        ))}
      </span>
      <span aria-hidden="true">{clamped.toFixed(1)}</span>
      <span className="sr-only">{spoken}</span>
      {count === undefined ? null : <span>({count})</span>}
    </span>
  );
}

/**
 * One star, filled `fill` of the way across.
 *
 * Two stacked glyphs with the filled one clipped by a width, rather than three
 * icons for empty/half/full: a clip is continuous, so `4.6` looks like `4.6`.
 */
function StarGlyph({ fill, className }: { fill: number; className: string }) {
  const portion = Math.min(Math.max(fill, 0), 1);

  return (
    <span className={cn('relative inline-block', className)}>
      <Icon name="star" className={cn(className, 'absolute inset-0 text-border')} />
      {portion === 0 ? null : (
        <span
          className="absolute inset-0 overflow-hidden"
          // A computed width, which is what makes the fill continuous. Style
          // attributes are permitted by the CSP's `style-src-attr` and are the
          // only way to express a value that is not known until render.
          style={{ width: `${portion * 100}%` }}
        >
          <Icon name="star" className={cn(className, 'text-brand')} fill="currentColor" />
        </span>
      )}
    </span>
  );
}
