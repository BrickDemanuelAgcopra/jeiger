import type { ComponentProps } from 'react';

import { cn } from '../lib/cn.js';

/**
 * One bar. `display` is the value already written for a reader (`$48.00`,
 * `12.3%`); `null` value means **not measured**, which is drawn as a dashed
 * tick on the baseline and never as a zero-height bar — a day nobody counted
 * and a day nothing happened must not look alike (P85e).
 */
export interface BarChartPoint {
  readonly key: string;
  /** The category, already localised — a date, an hour, a source. */
  readonly label: string;
  readonly value: number | null;
  readonly display: string | null;
}

export interface BarChartProps extends Omit<ComponentProps<'figure'>, 'children' | 'title'> {
  /** What the chart is of. Names the figure and the table; there is no legend for one series. */
  title: string;
  points: readonly BarChartPoint[];
  /** Written where a point was not measured: in the tooltip and the table. Translated by the caller. */
  unmeasuredLabel: string;
  /** The summary of the disclosure holding the table view. Translated by the caller. */
  tableLabel: string;
  /** The table's two column headers. Translated by the caller. */
  columns: { readonly label: string; readonly value: string };
  /** Labels under the first and last bars, e.g. the range's two dates. */
  axis?: { readonly start: string; readonly end: string };
  size?: 'sm' | 'md';
}

/**
 * A single-series bar chart for a dashboard (P89 · `ANA-1`, `HOME-6`).
 *
 * ## Why bars, and why built from boxes
 *
 * A day's count is a magnitude per category, and a sparse series (most days a
 * shop has two page views, some none) reads as noise on a line and as a
 * rhythm in bars. It is plain boxes rather than SVG so it renders from a Server
 * Component with no script, stays crisp at any width without a resize
 * observer, and keeps its rounded data ends — an SVG stretched with
 * `preserveAspectRatio="none"` would smear them.
 *
 * ## What a reader who cannot see it gets
 *
 * The plot is `aria-hidden`; the figure is named by its title, and the same
 * points are a real `<table>` inside a `<details>` beside it, with "not
 * measured" written out. Each bar also carries a `title`, which is the hover
 * layer a pointer gets with no JavaScript.
 *
 * One series, one hue (`--color-brand`, the design system's own validated
 * accent), no legend: the title names it (dataviz method, one series).
 */
export function BarChart({
  title,
  points,
  unmeasuredLabel,
  tableLabel,
  columns,
  axis,
  size = 'md',
  className,
  ...props
}: BarChartProps) {
  const peak = points.reduce((max, point) => Math.max(max, point.value ?? 0), 0);

  return (
    <figure
      data-slot="bar-chart"
      aria-label={title}
      className={cn('flex min-w-0 flex-col gap-1', className)}
      {...props}
    >
      <div
        aria-hidden
        className={cn(
          'flex items-end gap-0.5 border-b border-border',
          size === 'sm' ? 'h-12' : 'h-32',
        )}
      >
        {points.map((point) => {
          const tip = `${point.label}: ${point.display ?? unmeasuredLabel}`;
          if (point.value === null) {
            return (
              <div key={point.key} title={tip} className="flex h-full min-w-0 flex-1 items-end">
                <span className="block h-0 w-full border-t-2 border-dashed border-border-strong" />
              </div>
            );
          }
          const share = peak === 0 ? 0 : Math.max(0, point.value) / peak;
          return (
            <div key={point.key} title={tip} className="flex h-full min-w-0 flex-1 items-end">
              <span
                data-value={point.value}
                className="block w-full rounded-t-xs bg-brand"
                // A visible sliver for any non-zero value, so a 1 beside a 900 is not a 0.
                style={{ height: share === 0 ? 0 : `max(2px, ${(share * 100).toFixed(2)}%)` }}
              />
            </div>
          );
        })}
      </div>

      {axis === undefined ? null : (
        <div aria-hidden className="flex justify-between text-xs text-foreground-subtle">
          <span>{axis.start}</span>
          <span>{axis.end}</span>
        </div>
      )}

      <details className="text-xs">
        <summary className="cursor-pointer text-foreground-muted">{tableLabel}</summary>
        <table className="mt-2 w-full border-collapse text-left">
          <caption className="sr-only">{title}</caption>
          <thead>
            <tr className="border-b border-border">
              <th scope="col" className="py-1 pr-4 font-medium">
                {columns.label}
              </th>
              <th scope="col" className="py-1 text-right font-medium">
                {columns.value}
              </th>
            </tr>
          </thead>
          <tbody>
            {points.map((point) => (
              <tr key={point.key} className="border-b border-border last:border-0">
                <th scope="row" className="py-1 pr-4 font-normal">
                  {point.label}
                </th>
                <td className="py-1 text-right tabular-nums">{point.display ?? unmeasuredLabel}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

export interface BreakdownBarsRow {
  readonly key: string;
  readonly label: string;
  readonly value: number;
  readonly display: string;
}

export interface BreakdownBarsProps extends Omit<ComponentProps<'figure'>, 'children' | 'title'> {
  title: string;
  rows: readonly BreakdownBarsRow[];
  /** Said instead of an empty list. Translated by the caller. */
  emptyLabel: string;
}

/**
 * One metric sliced by one dimension — traffic source, placement — as labelled
 * horizontal bars, largest first as the API orders them.
 *
 * A list rather than a chart plus a legend: every row carries its own label
 * and its value in text, so identity is never colour alone and there is
 * nothing a table view would add.
 */
export function BreakdownBars({
  title,
  rows,
  emptyLabel,
  className,
  ...props
}: BreakdownBarsProps) {
  const peak = rows.reduce((max, row) => Math.max(max, row.value), 0);

  return (
    <figure
      data-slot="breakdown-bars"
      aria-label={title}
      className={cn('flex min-w-0 flex-col gap-2', className)}
      {...props}
    >
      <figcaption className="type-label text-foreground-muted">{title}</figcaption>
      {rows.length === 0 ? (
        <p className="text-sm text-foreground-muted">{emptyLabel}</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {rows.map((row) => (
            <li
              key={row.key}
              className="grid grid-cols-[minmax(0,2fr)_3fr_auto] items-center gap-3 text-sm"
            >
              <span className="truncate">{row.label}</span>
              <span aria-hidden className="h-2 overflow-hidden rounded-full bg-surface-sunken">
                <span
                  className="block h-full rounded-full bg-brand"
                  style={{
                    width:
                      peak === 0 ? 0 : `${((Math.max(0, row.value) / peak) * 100).toFixed(2)}%`,
                  }}
                />
              </span>
              <span className="tabular-nums text-foreground-muted">{row.display}</span>
            </li>
          ))}
        </ul>
      )}
    </figure>
  );
}
