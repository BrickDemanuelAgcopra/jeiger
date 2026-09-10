/**
 * Read a repeated or comma-separated query parameter as a list.
 *
 * **A query string has no arrays**, and the two conventions for pretending it
 * does disagree about the one-element case: `?types=business&types=product`
 * arrives as an array and `?types=business` arrives as a *string*. So an
 * `@IsArray()` on its own rejects every single-valued filter — which is the
 * common case, and which is exactly what a search URL somebody typed by hand
 * looks like.
 *
 * Both are accepted here, and so is the third convention a human would try:
 * `?types=business,product`. Empty segments are dropped, because `?badges=`
 * from a form with nothing selected is "no filter" rather than "a badge whose
 * name is the empty string".
 *
 * In `common/decorators` rather than beside the first DTO that needed it, for
 * the reason `Public` is there: it is an HTTP-boundary concern with no domain
 * of its own, and two modules already want it — `/search`'s seven list filters
 * and `/products/search`'s tags. A copy in each would be the same trap fixed
 * twice and, eventually, only once.
 *
 * The optional `map` converts each item, which is what `@Type(() => Number)`
 * cannot do here: `@Type` runs *before* this transform and would see one string
 * where the validator expects a list of numbers.
 */

import { Transform } from 'class-transformer';

export function QueryArray(map?: (item: string) => unknown): PropertyDecorator {
  return Transform(({ value }) => {
    if (value === undefined || value === null) return undefined;

    const items = (Array.isArray(value) ? value : [value])
      .flatMap((entry) => (typeof entry === 'string' ? entry.split(',') : [entry]))
      .map((entry) => (typeof entry === 'string' ? entry.trim() : entry))
      .filter((entry) => entry !== '');

    return map === undefined
      ? items
      : items.map((entry) => (typeof entry === 'string' ? map(entry) : entry));
  });
}
