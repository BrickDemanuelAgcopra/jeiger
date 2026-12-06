/**
 * The category cap on the add form and the listing editor (TASK-271, `BIZ-1`,
 * `BIZ-2`).
 *
 * The add form said "up to 10" while the listing refused a fourth category
 * (`catalog.max_categories_per_business`, 3), so the refusal came after the
 * whole form was filled in. These pin the selection that stops at the cap, the
 * primary kept to a ticked category, and the primary sent first on an add —
 * which is how the listing it creates picks its primary.
 */

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { primaryFirst } from '@/lib/add-business-form';
import { useCappedSelection } from '@/lib/capped-selection';

describe('useCappedSelection', () => {
  it('stops at the cap and turns the unticked boxes off', () => {
    const { result } = renderHook(() => useCappedSelection(3));
    act(() => {
      result.current.toggle('a', true);
      result.current.toggle('b', true);
      result.current.toggle('c', true);
    });
    expect(result.current.atCap).toBe(true);
    expect(result.current.isDisabled('d')).toBe(true);
    expect(result.current.isDisabled('a')).toBe(false);

    act(() => result.current.toggle('d', true));
    expect(result.current.selected).toEqual(['a', 'b', 'c']);

    act(() => result.current.toggle('b', false));
    expect(result.current.isDisabled('d')).toBe(false);
    act(() => result.current.toggle('d', true));
    expect(result.current.selected).toEqual(['a', 'c', 'd']);
  });

  it('keeps the primary to a ticked category, the first unless another is chosen', () => {
    const { result } = renderHook(() => useCappedSelection(3));
    act(() => {
      result.current.toggle('a', true);
      result.current.toggle('b', true);
    });
    expect(result.current.primary).toBe('a');

    act(() => result.current.choosePrimary('b'));
    expect(result.current.primary).toBe('b');

    act(() => result.current.toggle('b', false));
    expect(result.current.primary).toBe('a');
  });

  it('keeps a listing filed over the cap as it is, removable but not added to', () => {
    const { result } = renderHook(() => useCappedSelection(3, ['a', 'b', 'c', 'd'], 'c'));
    expect(result.current.over).toBe(true);
    expect(result.current.primary).toBe('c');
    expect(result.current.isDisabled('e')).toBe(true);

    act(() => result.current.toggle('a', false));
    expect(result.current.over).toBe(false);
    expect(result.current.selected).toEqual(['b', 'c', 'd']);
  });
});

describe('primaryFirst', () => {
  it('moves the chosen primary to the front and keeps the rest in order', () => {
    expect(primaryFirst(['a', 'b', 'c'], 'c')).toEqual(['c', 'a', 'b']);
    expect(primaryFirst(['a', 'b'], 'a')).toEqual(['a', 'b']);
  });

  it('changes nothing for no primary, or one that is not ticked', () => {
    expect(primaryFirst(['a', 'b'], undefined)).toEqual(['a', 'b']);
    expect(primaryFirst(['a', 'b'], 'z')).toEqual(['a', 'b']);
  });
});
