/**
 * One table, for the forty-odd lists this console shows.
 *
 * Every §40 screen is a filtered list of rows with a handful of columns, and
 * the markup for one is fifty lines of `<thead>`/`<tbody>` that differ only in
 * the cells. Forty copies of that is forty places for a `<caption>` to be
 * forgotten, for a header to stop being a `<th scope="col">`, or for a wide
 * table to escape its scroll container and take the sidebar with it.
 *
 * `AuditTable` keeps its own markup deliberately — its cells hold a nested diff
 * table and a disclosure, which is not a column definition — and is the
 * exception rather than the thing this replaces.
 *
 * ## Cells are rendered nodes keyed by column, not per-row render functions
 *
 * A `cell: (row) => …` API would be prettier to write and is the thing this
 * deliberately does not do: a function that returns JSX, passed as a prop, is a
 * component defined during render — a new identity on every pass, and what
 * `react/no-unstable-nested-components` exists to catch.
 *
 * Keying by column instead of by position is what makes that safe rather than
 * merely quiet. `K` is inferred from the column literals, so a row missing a
 * cell is a **compile error** and an extra one is too — which is stronger than
 * the positional array it replaces, where a column inserted in the middle
 * silently shifted every cell after it.
 *
 * ## The caption is required, not optional
 *
 * A screen reader announces a table by its caption, and a page with four
 * unlabelled tables is a page somebody has to enter and leave to work out what
 * each one is. `sr-only` by default because the panel's title is already
 * visible, but it has to be *written* — which is why it is a required prop and
 * not a defaulted one.
 *
 * ## Empty is a sentence, never an empty `<tbody>`
 *
 * "No rows", "nothing matched your filter" and "you cannot read this" are three
 * different facts, and a table with no rows says none of them. The screens pass
 * `empty`; `ReadNotice` in `panel.tsx` covers the third.
 */

import { TableScroll } from '@/components/panel';

export interface Column<K extends string> {
  /** Stable key. Also the key each row's cell is looked up by. */
  readonly key: K;
  readonly header: React.ReactNode;
  /** Monospace and breaking: ids, counts, timestamps, keys. */
  readonly mono?: boolean;
  /** Right-aligned: a numeric column reads far better that way. */
  readonly numeric?: boolean;
}

export interface Row<K extends string> {
  /** React's key, and the row's identity. */
  readonly key: string;
  readonly cells: Readonly<Record<K, React.ReactNode>>;
}

export function DataTable<K extends string>({
  caption,
  columns,
  rows,
  empty,
}: {
  /** Announced to a screen reader. Visually hidden; the panel title is visible. */
  readonly caption: string;
  readonly columns: readonly Column<K>[];
  readonly rows: readonly Row<K>[];
  /** What to say when there are no rows. A sentence, not a dash. */
  readonly empty: React.ReactNode;
}): React.JSX.Element {
  if (rows.length === 0) {
    return <output className="block text-sm text-foreground-muted">{empty}</output>;
  }

  return (
    <TableScroll>
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="text-left text-foreground-muted">
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={`py-2 pr-4 font-medium ${column.numeric === true ? 'text-right' : ''}`}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-t border-border align-top">
              {columns.map((column) => (
                <td key={column.key} className={cellClass(column)}>
                  {row.cells[column.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

function cellClass<K extends string>(column: Column<K>): string {
  return [
    'py-2 pr-4',
    column.mono === true ? 'font-mono text-xs break-all' : '',
    column.numeric === true ? 'text-right tabular-nums' : '',
  ]
    .filter((entry) => entry.length > 0)
    .join(' ');
}

/**
 * A count and its page, as one sentence.
 *
 * Every paged list in this console shows "20 of 143", and writing that inline
 * forty times is forty chances to show the page size where the total belongs.
 */
export function pageSummary(
  shown: number,
  total: number,
  noun: string,
  /** The noun for exactly one, when it is not `noun` ("1 submission", not "1 submissions"). */
  singular?: string,
): string {
  if (total === 0) return `No ${noun}.`;
  if (shown >= total) return `${total} ${total === 1 && singular !== undefined ? singular : noun}.`;
  return `${shown} of ${total} ${noun}.`;
}

/** An em dash for a cell with nothing in it, so a blank cell is never ambiguous. */
export function Dash(): React.JSX.Element {
  return <span className="text-foreground-subtle">—</span>;
}
