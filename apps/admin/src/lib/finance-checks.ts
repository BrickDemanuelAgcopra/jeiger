/**
 * The finance reads that had no screen (TASK-340 · `MON-6`): which there are,
 * what each asks the API, and how an answer of any shape becomes rows.
 *
 * Eight `GET /admin/finance/*` routes shipped without a page. They are
 * read-only and differently shaped, so one generic table shows each: a list
 * answer becomes one row per item, anything else one row per field. Nested
 * values are shown as compact JSON rather than dropped — a screen that hid a
 * field would be worse than an unpolished one.
 */

export const FINANCE_CHECKS = [
  { key: 'failures', label: 'Payment failures', path: 'failures', windowed: true },
  { key: 'reconciliation', label: 'Reconciliation', path: 'reconciliation', windowed: true },
  { key: 'tax', label: 'Tax collected', path: 'tax', windowed: true },
  { key: 'webhooks', label: 'Webhook log', path: 'webhooks', windowed: false },
  { key: 'fraud-alerts', label: 'Fraud alerts', path: 'fraud-alerts', windowed: false },
  { key: 'bank-payouts', label: 'Bank payouts', path: 'payouts', windowed: false },
  { key: 'payout-accounts', label: 'Payout accounts', path: 'payout-accounts', windowed: false },
  { key: 'invoices', label: 'Invoices', path: 'invoices', windowed: false },
] as const;

export type FinanceCheck = (typeof FINANCE_CHECKS)[number];

export function financeCheckOf(raw: string | string[] | undefined): FinanceCheck | null {
  return FINANCE_CHECKS.find((check) => check.key === raw) ?? null;
}

/** The last thirty days as the API's window: inclusive `from`, exclusive `to`. */
export function financeWindow(now: Date): { from: string; to: string } {
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  const from = new Date(to.getTime() - 30 * 86_400_000);
  return { from: from.toISOString(), to: to.toISOString() };
}

export function financeCheckPath(check: FinanceCheck, now: Date): string {
  if (!check.windowed) return `/admin/finance/${check.path}`;
  const window = financeWindow(now);
  return `/admin/finance/${check.path}?from=${encodeURIComponent(window.from)}&to=${encodeURIComponent(window.to)}`;
}

/** The most rows one check shows. */
export const FINANCE_CHECK_ROWS_MAX = 100;

function cell(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * An answer as a table. `{ items: [...] }` (or a bare array) is one row per
 * item with the union of their fields as columns, in first-seen order;
 * anything else is two columns, field and value.
 */
export function financeTable(answer: unknown): {
  columns: string[];
  rows: Record<string, string>[];
  truncated: boolean;
} {
  const list = Array.isArray(answer) ? answer : isRecord(answer) ? answer['items'] : undefined;
  if (Array.isArray(list)) {
    const shown = list.slice(0, FINANCE_CHECK_ROWS_MAX);
    const columns: string[] = [];
    for (const item of shown) {
      for (const key of isRecord(item) ? Object.keys(item) : ['value']) {
        if (!columns.includes(key)) columns.push(key);
      }
    }
    return {
      columns,
      rows: shown.map((item) =>
        Object.fromEntries(
          columns.map((key) => [
            key,
            cell(isRecord(item) ? item[key] : key === 'value' ? item : null),
          ]),
        ),
      ),
      truncated: list.length > shown.length,
    };
  }
  if (isRecord(answer)) {
    return {
      columns: ['field', 'value'],
      rows: Object.entries(answer).map(([field, value]) => ({ field, value: cell(value) })),
      truncated: false,
    };
  }
  return { columns: ['value'], rows: [{ value: cell(answer) }], truncated: false };
}
