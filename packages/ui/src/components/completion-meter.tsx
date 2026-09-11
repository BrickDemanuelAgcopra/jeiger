import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.js';

export interface CompletionMeterProps extends Omit<ComponentProps<'div'>, 'children'> {
  /** `0`–`100`. `PROF-4`'s percentage, computed by the server. */
  value: number;
  /** The visible label. Translated by the caller. */
  label: string;
  /**
   * What is still missing, as already-localised phrases.
   *
   * Rendered as a list rather than a count, because "3 things left" tells
   * somebody there is work without telling them what it is — and the whole
   * point of a completion meter is to be actionable.
   */
  missing?: readonly string[];
  /** Copy for the list heading. Translated by the caller. */
  missingLabel?: string;
  size?: 'sm' | 'md';
}

/**
 * A stable empty list.
 *
 * `missing = []` as a default would be a fresh array on every render, which
 * breaks referential equality for anything memoising on it.
 */
const NOTHING_MISSING: readonly string[] = Object.freeze([]);

/**
 * Profile completion (`PROF-4`, feature map §2 "Profile completion % / preview").
 *
 * ## A `<progress>`, not a styled `<div>`
 *
 * The element exists, it is announced as a progress bar with its value, and it
 * works with `max`/`value` rather than with a width that a screen reader cannot
 * see. A bar built from nested `<div>`s needs `role="progressbar"` plus three
 * `aria-value*` attributes to say the same thing, and the version that forgets
 * one of them is the version that ships.
 *
 * ## The number is visible, not only in the bar
 *
 * A bar conveys its value through length alone, which is a single sensory
 * characteristic (WCAG 1.3.3) and a contrast question for anybody who cannot
 * distinguish the fill. `RatingStars` prints its numeral for the same reason.
 *
 * ## 100 is exact
 *
 * The server floors the percentage rather than rounding it, precisely so a
 * profile with one thing left shows 99 rather than a 100 that disagrees with
 * the list underneath. This component does not round it back up.
 */
export function CompletionMeter({
  value,
  label,
  missing = NOTHING_MISSING,
  missingLabel = 'Still to do',
  size = 'md',
  className,
  ...props
}: CompletionMeterProps): React.JSX.Element {
  const pct = Math.min(100, Math.max(0, Math.trunc(value)));

  return (
    <div className={cn('flex flex-col gap-2', className)} {...props}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="type-body-sm font-medium text-foreground">{label}</span>
        <span className="type-body-sm tabular-nums text-foreground-muted">{pct}%</span>
      </div>

      <progress
        className={cn(
          'w-full overflow-hidden rounded-full bg-surface-muted',
          size === 'sm' ? 'h-1.5' : 'h-2.5',
        )}
        max={100}
        value={pct}
      />

      {missing.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="type-caption text-foreground-subtle">{missingLabel}</span>
          <ul className="flex flex-wrap gap-x-3 gap-y-1 type-caption text-foreground-muted">
            {missing.map((entry) => (
              <li key={entry}>{entry}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
