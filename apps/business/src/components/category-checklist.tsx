'use client';

/**
 * A listing's categories, picked from a tree of over a thousand (TASK-273 ·
 * `TAX-1`, `BIZ-2`).
 *
 * The business tree mirrors Yelp's list since TASK-273, and both the add form
 * and the listing editor used to draw every category as a checkbox. Here:
 *
 * - **What is chosen is submitted by hidden inputs**, one per ticked id in the
 *   order it was ticked, so what the boxes on screen happen to show never
 *   changes what is sent. The boxes carry no `name`.
 * - **The chosen ones lead**, as chips that remove them, labelled by path.
 * - **A search** shows the matching categories by path ("Sports & Recreation ›
 *   Bowling Alleys"), at most `SHOWN` of them, and says how many more there are.
 * - **With no search**, each root is a fold (`<details>`) whose boxes are drawn
 *   only once it is opened, so the page holds a few dozen controls, not a
 *   thousand.
 *
 * The cap stays `useCappedSelection`'s: an unticked box turns off at the cap.
 */

import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import type { Category } from '@jeiger/contracts';
import { Checkbox, Input } from '@jeiger/ui';

import type { CappedSelection } from '@/lib/capped-selection';
import { narrowCategoryOptions } from '@/lib/product-form';

/** Search results drawn at once; the rest are counted. */
export const SHOWN = 40;

export interface CategoryChecklistLabels {
  readonly search: string;
  readonly searchPlaceholder: string;
  readonly matches: (count: number) => string;
  readonly more: (count: number) => string;
  readonly chosen: string;
  readonly remove: (path: string) => string;
}

interface Node {
  readonly row: Category;
  readonly children: readonly Category[];
}

function bySiblingOrder(a: Category, b: Category): number {
  return a.position - b.position || a.name.localeCompare(b.name);
}

/** Roots with their kinds, in the taxonomy's own order. */
export function categoryNodes(categories: readonly Category[]): Node[] {
  const roots = categories.filter((row) => row.parentId === null);
  // oxlint-disable-next-line unicorn/no-array-sort -- a fresh array from `.filter()`
  roots.sort(bySiblingOrder);
  return roots.map((row) => {
    const children = categories.filter((child) => child.parentId === row.id);
    // oxlint-disable-next-line unicorn/no-array-sort -- a fresh array from `.filter()`
    children.sort(bySiblingOrder);
    return { row, children };
  });
}

/** Every category as `{ value, label }`, its label its path. */
export function categoryPaths(nodes: readonly Node[]): { value: string; label: string }[] {
  return nodes.flatMap(({ row, children }) => [
    { value: row.id, label: row.name },
    ...children.map((child) => ({ value: child.id, label: `${row.name} › ${child.name}` })),
  ]);
}

/** A category's path, "Root › Kind", or its id when it is not in the list. */
export function categoryPathOf(categories: readonly Category[], id: string): string {
  const row = categories.find((category) => category.id === id);
  if (row === undefined) return id;
  const parent =
    row.parentId === null ? undefined : categories.find((category) => category.id === row.parentId);
  return parent === undefined ? row.name : `${parent.name} › ${row.name}`;
}

/** The checklist's words, from the `categoryPicker` messages. */
export function useCategoryChecklistLabels(): CategoryChecklistLabels {
  const t = useTranslations('categoryPicker');
  return {
    search: t('search'),
    searchPlaceholder: t('searchPlaceholder'),
    matches: (count) => t('matches', { count }),
    more: (count) => t('more', { count }),
    chosen: t('chosen'),
    remove: (path) => t('remove', { path }),
  };
}

export function CategoryChecklist({
  categories,
  picked,
  name,
  labels,
  footer,
}: {
  readonly categories: readonly Category[];
  readonly picked: CappedSelection;
  /** The form field the chosen ids are sent as. */
  readonly name: string;
  readonly labels: CategoryChecklistLabels;
  /** Drawn under the boxes (the count, the primary). */
  readonly footer?: ReactNode;
}): React.JSX.Element {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const nodes = categoryNodes(categories);
  const paths = categoryPaths(nodes);
  const pathOf = (id: string): string => categoryPathOf(categories, id);

  const searching = query.trim() !== '';
  const found = searching ? narrowCategoryOptions(paths, query, '') : [];

  const box = (id: string, label: string): React.JSX.Element => (
    <Checkbox
      key={id}
      value={id}
      label={label}
      checked={picked.isChecked(id)}
      disabled={picked.isDisabled(id)}
      onCheckedChange={(ticked) => picked.toggle(id, ticked === true)}
    />
  );

  return (
    <div className="space-y-3" data-slot="category-checklist">
      {picked.selected.map((id) => (
        <input key={id} type="hidden" name={name} value={id} />
      ))}

      {picked.selected.length === 0 ? null : (
        <ul aria-label={labels.chosen} className="flex flex-wrap gap-2">
          {picked.selected.map((id) => (
            <li key={id}>
              <button
                type="button"
                onClick={() => picked.toggle(id, false)}
                aria-label={labels.remove(pathOf(id))}
                className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-muted px-3 py-1 type-body-sm text-foreground hover:bg-surface-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {pathOf(id)}
                <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <Input
        type="search"
        label={labels.search}
        placeholder={labels.searchPlaceholder}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        // Enter in a search box would submit the form.
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.preventDefault();
        }}
        autoComplete="off"
      />
      <output aria-live="polite" className="block type-caption text-foreground-muted">
        {searching ? labels.matches(found.length) : null}
      </output>

      {searching ? (
        <div className="grid gap-2 sm:grid-cols-2" data-slot="category-results">
          {found.slice(0, SHOWN).map((path) => box(path.value, path.label))}
          {found.length > SHOWN ? (
            <p className="type-caption text-foreground-muted sm:col-span-2">
              {labels.more(found.length - SHOWN)}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="space-y-2">
          {nodes.map(({ row, children }) =>
            children.length === 0 ? (
              <div key={row.id} data-slot="category-group">
                {box(row.id, row.name)}
              </div>
            ) : (
              <details
                key={row.id}
                data-slot="category-group"
                className="rounded-input border border-border px-3 py-2"
                onToggle={(event) => {
                  const isOpen = event.currentTarget.open;
                  setOpen((current) => {
                    const next = new Set(current);
                    if (isOpen) next.add(row.id);
                    else next.delete(row.id);
                    return next;
                  });
                }}
              >
                <summary className="cursor-pointer type-label">
                  {row.name}{' '}
                  <span className="type-caption text-foreground-muted">({children.length})</span>
                </summary>
                {open.has(row.id) ? (
                  <div className="mt-2 space-y-2">
                    {box(row.id, row.name)}
                    <div className="grid gap-2 ps-6 sm:grid-cols-2">
                      {children.map((child) => box(child.id, child.name))}
                    </div>
                  </div>
                ) : null}
              </details>
            ),
          )}
        </div>
      )}

      {footer}
    </div>
  );
}
