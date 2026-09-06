import { describe, expect, it } from 'vitest';
import { cn } from '../src/lib/cn.js';

describe('cn', () => {
  it('joins plain class names', () => {
    expect(cn('px-2', 'py-1')).toBe('px-2 py-1');
  });

  it('resolves the conditional forms clsx accepts', () => {
    const isActive = false;
    expect(
      cn('base', isActive && 'never', undefined, null, ['a', 'b'], { c: true, d: false }),
    ).toBe('base a b c');
  });

  it('lets a later class win over an earlier conflicting one', () => {
    // The reason twMerge is here: every component takes `className` and a
    // caller must be able to override the component's own padding or colour.
    expect(cn('p-2', 'p-4')).toBe('p-4');
    expect(cn('bg-brand text-sm', 'bg-danger')).toBe('text-sm bg-danger');
  });

  it('keeps non-conflicting classes from both sides', () => {
    expect(cn('rounded-card border', 'shadow-sm')).toBe('rounded-card border shadow-sm');
  });

  it('returns an empty string when given nothing', () => {
    expect(cn()).toBe('');
    expect(cn(undefined, false, null)).toBe('');
  });
});
