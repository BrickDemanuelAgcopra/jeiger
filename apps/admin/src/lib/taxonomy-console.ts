/**
 * Which categories the taxonomy console draws (TASK-273 · `TAX-1`).
 *
 * The trees mirror Yelp's list since TASK-273, about 2,700 rows across both
 * kinds, and the console drew every one with its own edit form: the page timed
 * out under axe and a create's re-render outlasted the e2e's wait. As the
 * Global Settings console learned (TASK-161), a page of a few thousand forms is
 * not a page. So the console draws at most `CONSOLE_ROWS`:
 *
 * - **no search**: the most recently changed first, so a category somebody
 *   just created or edited is at the top;
 * - **a search** (`?q=`): every word in the name, slug or a synonym, accents
 *   and case ignored, alphabetical.
 *
 * Pure, and without `server-only`, so the unit test reads the same rule.
 */

import type { Category } from '@jeiger/contracts';

export const CONSOLE_ROWS = 100;

function fold(text: string): string {
  return text
    .normalize('NFD')
    .replaceAll(/\p{Diacritic}/gu, '')
    .toLowerCase();
}

/** The query parameter, read as one trimmed string (a repeated one: its first value). */
export function consoleQueryOf(value: string | readonly string[] | undefined): string {
  const first = typeof value === 'string' ? value : value?.[0];
  return (first ?? '').trim().slice(0, 100);
}

export function categoriesShown(
  rows: readonly Category[],
  query: string,
): { readonly shown: Category[]; readonly matched: number } {
  const words = fold(query)
    .split(/\s+/u)
    .filter((word) => word !== '');
  if (words.length === 0) {
    const recent = rows.toSorted(
      (left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) || left.name.localeCompare(right.name),
    );
    return { shown: recent.slice(0, CONSOLE_ROWS), matched: rows.length };
  }
  const matching = rows
    .filter((row) => {
      const text = fold([row.name, row.slug, ...row.synonyms].join(' '));
      return words.every((word) => text.includes(word));
    })
    .toSorted((left, right) => left.name.localeCompare(right.name));
  return { shown: matching.slice(0, CONSOLE_ROWS), matched: matching.length };
}
