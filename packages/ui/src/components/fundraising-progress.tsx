import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.js';

export interface FundraisingProgressProps extends Omit<ComponentProps<'div'>, 'children'> {
  /**
   * How full the bar is, `0`–`100` — `fundraisingBarPercent` in
   * `@jeiger/contracts`, which caps a passed goal at full.
   */
  value: number;
  /** "£420 raised", already formatted and translated by the caller. */
  raised: string;
  /** "of £1,000 goal". */
  goal: string;
  /**
   * The percentage as the totals say it — "42%", or "140%" once the goal is
   * passed. Printed beside the bar because a bar cannot show past full.
   */
  percentLabel: string;
  /** Short facts under the bar ("12 donors", "£50 pledged"), already translated. */
  facts?: readonly string[];
  /** The bar's accessible name ("Raised towards the goal"). */
  label: string;
}

const NO_FACTS: readonly string[] = Object.freeze([]);

/**
 * A fundraising campaign's totals bar (`RSVP-5`, feature map §14 row 6 —
 * "totals"; TASK-103c).
 *
 * A `<progress>` for the reason `CompletionMeter` gives: it is announced as a
 * progress bar with its value. The figures are printed as well as drawn —
 * length alone is a single sensory characteristic (WCAG 1.3.3) — and every
 * figure arrives formatted: the totals are `fundraisingTotals`' and the money
 * is the caller's locale, so nothing here does arithmetic on money.
 */
export function FundraisingProgress({
  value,
  raised,
  goal,
  percentLabel,
  facts = NO_FACTS,
  label,
  className,
  ...props
}: FundraisingProgressProps): React.JSX.Element {
  const pct = Math.min(100, Math.max(0, Math.trunc(value)));

  return (
    <div className={cn('flex flex-col gap-2', className)} {...props}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="type-body-sm">
          <span className="font-semibold text-foreground tabular-nums">{raised}</span>{' '}
          <span className="text-foreground-muted tabular-nums">{goal}</span>
        </p>
        <span className="type-body-sm font-medium tabular-nums text-foreground">
          {percentLabel}
        </span>
      </div>
      <progress
        aria-label={label}
        className="h-2.5 w-full overflow-hidden rounded-full bg-surface-muted"
        max={100}
        value={pct}
      />
      {facts.length === 0 ? null : (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 type-caption text-foreground-muted">
          {facts.map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
