'use client';

import type { Cell, ReactTable, Row, RowData, TableFeatures } from '@tanstack/react-table';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn.js';

/**
 * The cells of a row, honouring column visibility when that feature is
 * registered.
 *
 * `getVisibleCells` comes from `columnVisibilityFeature`, which a table need
 * not register — so reaching for it unconditionally would make this component
 * usable only by tables that opt into hiding columns. `getAllCells` is on the
 * core row and always present.
 */
function cellsOf<TFeatures extends TableFeatures, TData extends RowData>(
  row: Row<TFeatures, TData>,
): Array<Cell<TFeatures, TData, unknown>> {
  const withVisibility = row as {
    getVisibleCells?: () => Array<Cell<TFeatures, TData, unknown>>;
    getAllCells: () => Array<Cell<TFeatures, TData, unknown>>;
  };
  return withVisibility.getVisibleCells?.() ?? withVisibility.getAllCells();
}

/**
 * The presentational half of a TanStack table.
 *
 * TanStack Table v9 registers features statically — `tableFeatures({...})`
 * decides which of sorting, filtering, pagination and selection a table even
 * has, and that choice belongs to the screen, not to a shared component. So
 * this component takes a *built* table instance and renders it; the caller
 * calls `useTable` and keeps full type inference over its own feature set.
 *
 * ```tsx
 * const features = tableFeatures({ rowSortingFeature, sortedRowModel: createSortedRowModel() });
 * const table = useTable({ features, columns, data });
 * return <DataTable table={table} caption="Event participants" />;
 * ```
 *
 * `caption` is not optional decoration: a data table without one is an
 * unlabelled grid to a screen reader (WCAG 1.3.1). Pass `captionHidden` to
 * keep it visually hidden where the surrounding heading already names it.
 */
export interface DataTableProps<TFeatures extends TableFeatures, TData extends RowData> {
  table: ReactTable<TFeatures, TData, unknown>;
  /** Accessible name for the table. */
  caption: string;
  captionHidden?: boolean;
  /** Rendered in place of the rows when the table has none. */
  empty?: ReactNode;
  className?: string;
}

export function DataTable<TFeatures extends TableFeatures, TData extends RowData>({
  table,
  caption,
  captionHidden = false,
  empty = 'No results.',
  className,
}: DataTableProps<TFeatures, TData>) {
  const headerGroups = table.getHeaderGroups();
  const { rows } = table.getRowModel();
  const columnCount = headerGroups.at(-1)?.headers.length ?? 1;

  return (
    // The wrapper scrolls, not the page: a wide table must never force
    // horizontal scrolling on the document (WCAG 1.4.10).
    <div className={cn('w-full overflow-x-auto rounded-card border border-border', className)}>
      <table data-slot="data-table" className="w-full caption-bottom text-sm">
        <caption className={cn('p-4 text-foreground-muted', captionHidden && 'sr-only')}>
          {caption}
        </caption>
        <thead data-slot="data-table-header" className="border-b border-border">
          {headerGroups.map((headerGroup) => (
            <tr key={headerGroup.id}>
              {headerGroup.headers.map((header) => (
                <th
                  key={header.id}
                  scope="col"
                  colSpan={header.colSpan}
                  className="h-10 px-3 text-left align-middle font-medium text-foreground-muted"
                >
                  {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                </th>
              ))}
            </tr>
          ))}
        </thead>
        <tbody data-slot="data-table-body">
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columnCount} className="h-24 px-3 text-center text-foreground-muted">
                {empty}
              </td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr
                key={row.id}
                data-slot="data-table-row"
                className="border-b border-border last:border-0 hover:bg-surface-muted"
              >
                {cellsOf(row).map((cell) => (
                  <td key={cell.id} className="px-3 py-2 align-middle">
                    <table.FlexRender cell={cell} />
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

/*
 * Re-exported so a consuming app has one import for the whole table, and so
 * that every surface builds tables against the same pinned version.
 */
export {
  createColumnHelper,
  flexRender,
  tableFeatures,
  useTable,
  type ColumnDef,
  type ReactTable,
  type RowData,
  type TableFeatures,
} from '@tanstack/react-table';
