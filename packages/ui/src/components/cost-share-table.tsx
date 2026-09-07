import { cn } from '../lib/cn.js';
import { formatMoney, shareOf } from '../lib/money.js';
import type { CostShareScheme } from '../tokens.js';
import { Icon } from './icon.js';

export interface CostShareRow {
  id: string;
  name: string;
  /** Defaults to "Organizer" for the first row, "Participant" for the rest. */
  role?: string;
  /** Whole percent. Ignored under `RPS_CHALLENGE`, where the game decides. */
  percent: number;
  /** Invitation status, e.g. `Accepted` (feature map §12). */
  status?: string;
}

export interface CostShareTableProps {
  rows: readonly CostShareRow[];
  /** Event total in minor units (see `lib/money.ts`). */
  totalMinor: number;
  currency: string;
  scheme: CostShareScheme;
  /** Show the ± stepper. Only meaningful for `CUSTOM`. */
  editable?: boolean;
  onChange?: (rows: readonly CostShareRow[]) => void;
  /**
   * Allowed percentages, from `costshare.pct_steps` (PDD §21, default 10…100
   * in tens). Passed in rather than assumed: the step size is configuration,
   * and a component that hard-coded 10 would be a product rule living in code.
   */
  percentSteps?: readonly number[];
  className?: string;
  locale?: string;
}

const DEFAULT_STEP = 10;

/**
 * The apportionment table (PDD §8.3, feature map §12).
 *
 * Renders who owes what under the chosen cost-share scheme, and refuses to look
 * settled when it is not: shares that do not total 100% show the sum in the
 * danger colour *and* say so in words, because a red number alone is not a
 * message (WCAG 1.4.1, 3.3.1).
 *
 * Under `RPS_CHALLENGE` there is nothing to apportion — the game's loser pays
 * everything (PDD §9) — so the share column reads "RPS" and the validity rule
 * is suspended rather than failing against a table it does not apply to.
 *
 * Every amount is derived from `totalMinor` with integer arithmetic. The table
 * displays; it never becomes the source of a charge.
 */
export function CostShareTable({
  rows,
  totalMinor,
  currency,
  scheme,
  editable,
  onChange,
  percentSteps,
  className,
  locale,
}: CostShareTableProps) {
  const decided = scheme === 'RPS_CHALLENGE';
  const sum = rows.reduce((total, row) => total + row.percent, 0);
  const balanced = decided || sum === 100;
  const step = percentSteps?.length
    ? Math.min(...percentSteps.filter((value) => value > 0))
    : DEFAULT_STEP;

  const adjust = (id: string, delta: number) => {
    onChange?.(
      rows.map((row) =>
        row.id === id ? { ...row, percent: Math.min(100, Math.max(0, row.percent + delta)) } : row,
      ),
    );
  };

  return (
    <div
      data-slot="cost-share-table"
      className={cn('overflow-hidden rounded-md border border-border bg-surface', className)}
    >
      <table className="w-full border-collapse text-left">
        <caption className="sr-only">
          Cost sharing for this event. Estimated total {formatMoney(totalMinor, currency, locale)}.
        </caption>
        <thead>
          <tr className="bg-surface-muted">
            <th scope="col" className="type-label px-3.5 py-2.5 text-foreground-subtle">
              Participant
            </th>
            <th scope="col" className="type-label px-3.5 py-2.5 text-right text-foreground-subtle">
              Share
            </th>
            <th scope="col" className="type-label px-3.5 py-2.5 text-right text-foreground-subtle">
              Owes
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={row.id} className="border-t border-border">
              <th scope="row" className="px-3.5 py-3 font-normal">
                <span className="grid min-w-0 gap-0.5">
                  <span className="type-body-sm truncate font-semibold">{row.name}</span>
                  <span className="type-caption text-foreground-subtle">
                    {row.role ?? (index === 0 ? 'Organizer' : 'Participant')}
                    {row.status ? ` · ${row.status}` : ''}
                  </span>
                </span>
              </th>
              <td className="px-3.5 py-3">
                <span className="flex items-center justify-end gap-1.5 type-mono">
                  {editable && !decided ? (
                    <button
                      type="button"
                      aria-label={`Decrease ${row.name}'s share by ${step} percent`}
                      onClick={() => adjust(row.id, -step)}
                      disabled={row.percent <= 0}
                      className="jg-stepper"
                    >
                      <Icon name="chevron-down" className="size-3.5" />
                    </button>
                  ) : null}
                  <span
                    className={cn(
                      'min-w-10 text-right',
                      decided ? 'text-foreground-subtle' : 'text-foreground',
                    )}
                  >
                    {decided ? 'RPS' : `${row.percent}%`}
                  </span>
                  {editable && !decided ? (
                    <button
                      type="button"
                      aria-label={`Increase ${row.name}'s share by ${step} percent`}
                      onClick={() => adjust(row.id, step)}
                      disabled={row.percent >= 100}
                      className="jg-stepper"
                    >
                      <Icon name="chevron-down" className="size-3.5 rotate-180" />
                    </button>
                  ) : null}
                </span>
              </td>
              <td
                className={cn(
                  'type-mono px-3.5 py-3 text-right',
                  decided ? 'text-foreground-subtle' : 'text-foreground',
                )}
              >
                {decided
                  ? 'winner free'
                  : formatMoney(shareOf(totalMinor, row.percent), currency, locale)}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t border-border-strong bg-surface-muted">
            <th scope="row" className="type-body-sm px-3.5 py-3 font-semibold">
              Estimated total
            </th>
            <td
              className={cn(
                'type-mono px-3.5 py-3 text-right',
                balanced ? 'text-success' : 'text-danger',
              )}
            >
              {decided ? '—' : `${sum}%`}
            </td>
            <td className="type-price px-3.5 py-3 text-right">
              {formatMoney(totalMinor, currency, locale)}
            </td>
          </tr>
        </tfoot>
      </table>

      {balanced ? null : (
        <p role="alert" className="type-caption bg-danger-soft px-3.5 py-2 text-danger">
          Shares add up to {sum}%. They must total 100% before invitations can be sent.
        </p>
      )}
    </div>
  );
}
