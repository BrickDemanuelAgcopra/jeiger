'use client';

/**
 * A set of ticked ids that stops at a cap (TASK-271).
 *
 * The listing's categories are capped (`catalog.max_categories_per_business`,
 * 3), and the add form used to say "up to 10" and let six be ticked, so the
 * refusal came after the whole form was filled in. Here the unticked boxes
 * turn off once the cap is reached, and the primary is kept to one of the
 * ticked ids — the first ticked unless somebody chose another.
 *
 * A listing that already holds more than the cap (filed before it was
 * enforced) keeps them all ticked: they can be unticked, none can be added,
 * and `over` says so.
 */

import { useState } from 'react';

export interface CappedSelection {
  readonly selected: readonly string[];
  readonly primary: string | undefined;
  readonly atCap: boolean;
  readonly over: boolean;
  isChecked(id: string): boolean;
  /** Whether a box can be ticked now: ticked ones always can be unticked. */
  isDisabled(id: string): boolean;
  toggle(id: string, checked: boolean): void;
  choosePrimary(id: string): void;
}

export function useCappedSelection(
  max: number,
  initial: readonly string[] = [],
  initialPrimary?: string | null,
): CappedSelection {
  const [selected, setSelected] = useState<readonly string[]>(initial);
  const [chosen, setChosen] = useState<string | undefined>(initialPrimary ?? undefined);

  const primary = chosen !== undefined && selected.includes(chosen) ? chosen : selected[0];
  const atCap = selected.length >= max;

  return {
    selected,
    primary,
    atCap,
    over: selected.length > max,
    isChecked: (id) => selected.includes(id),
    isDisabled: (id) => atCap && !selected.includes(id),
    toggle: (id, checked) => {
      setSelected((current) => {
        if (!checked) return current.filter((value) => value !== id);
        if (current.includes(id) || current.length >= max) return current;
        return [...current, id];
      });
    },
    choosePrimary: setChosen,
  };
}
