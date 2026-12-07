'use client';

/**
 * A category box with a search beside it (TASK-273 · `TAX-1`, `BIZ-3`).
 *
 * The product tree mirrors Yelp's list, over a thousand kinds, which no one
 * scrolls. The box stays the kit's native `<select>` (typeahead, the phone's
 * own picker, a value with no script) and the search narrows its options
 * (`narrowCategoryOptions`); the chosen option is never filtered away, so
 * typing never changes what is saved. The search box has no `name`: it is not
 * part of the form.
 *
 * Uncontrolled like every box in the product form, and keyed by the caller on
 * the stored value (`Select`'s TASK-253 rule), so a save that changes the
 * category remounts it.
 */

import { useId, useState, type ComponentProps } from 'react';
import { Input, Select } from '@jeiger/ui';

import { narrowCategoryOptions, type CategoryOption } from '@/lib/product-form';

export interface CategorySearchSelectProps extends Pick<
  ComponentProps<'select'>,
  'aria-invalid' | 'aria-describedby'
> {
  readonly name: string;
  readonly label: string;
  readonly hint: string;
  readonly searchLabel: string;
  readonly searchPlaceholder: string;
  /** "12 categories match" — announced as the list narrows. */
  readonly matches: (count: number) => string;
  readonly options: readonly CategoryOption[];
  readonly defaultValue: string;
  /** Told the chosen value, so a sibling box can follow it (the stock box). */
  readonly onChosen?: (value: string) => void;
}

export function CategorySearchSelect({
  name,
  label,
  hint,
  searchLabel,
  searchPlaceholder,
  matches,
  options,
  defaultValue,
  onChosen,
  ...describedBy
}: CategorySearchSelectProps) {
  const statusId = useId();
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState(defaultValue);
  const shown = narrowCategoryOptions(options, query, chosen);
  // Counted without the kept choice, which stays whether or not it matches.
  const matchCount = narrowCategoryOptions(options, query, '').filter(
    (option) => option.value !== '',
  ).length;

  return (
    <div className="grid gap-2" data-slot="category-search">
      <Input
        type="search"
        label={searchLabel}
        placeholder={searchPlaceholder}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        // Enter in a search box would submit the product form.
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.preventDefault();
        }}
        autoComplete="off"
        aria-controls={`${statusId}-select`}
        aria-describedby={statusId}
      />
      <output id={statusId} aria-live="polite" className="type-caption text-foreground-muted">
        {query.trim() === '' ? null : matches(matchCount)}
      </output>
      <Select
        id={`${statusId}-select`}
        name={name}
        label={label}
        hint={hint}
        defaultValue={defaultValue}
        onChange={(value) => {
          setChosen(value);
          onChosen?.(value);
        }}
        options={shown}
        {...describedBy}
      />
    </div>
  );
}
