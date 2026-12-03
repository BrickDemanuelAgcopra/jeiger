/**
 * `Select` follows a new stored value (TASK-253). A dashboard form re-renders
 * with the saved value as `defaultValue` after its action; a mounted native
 * `<select>` ignores the change, and React's form reset then restored the
 * option selected at mount — "$$" saved, "—" shown.
 */

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Select } from '../src/components/select.js';

const OPTIONS = [
  { value: '', label: '—' },
  { value: '2', label: '$$' },
];

describe('Select', () => {
  it('shows a new defaultValue when the stored value changes', () => {
    const { rerender } = render(
      <Select name="priceLevel" label="Price range" defaultValue="" options={OPTIONS} />,
    );
    expect(screen.getByLabelText('Price range')).toHaveValue('');

    rerender(<Select name="priceLevel" label="Price range" defaultValue="2" options={OPTIONS} />);
    expect(screen.getByLabelText('Price range')).toHaveValue('2');
  });

  it('keeps the option selected after a form reset', () => {
    const { container, rerender } = render(
      <form>
        <Select name="priceLevel" label="Price range" defaultValue="" options={OPTIONS} />
      </form>,
    );
    rerender(
      <form>
        <Select name="priceLevel" label="Price range" defaultValue="2" options={OPTIONS} />
      </form>,
    );
    container.querySelector('form')?.reset();
    expect(screen.getByLabelText('Price range')).toHaveValue('2');
  });

  it('leaves a controlled select to its value', () => {
    const { rerender } = render(
      <Select label="Sort" value="" onChange={() => undefined} options={OPTIONS} />,
    );
    rerender(<Select label="Sort" value="2" onChange={() => undefined} options={OPTIONS} />);
    expect(screen.getByLabelText('Sort')).toHaveValue('2');
  });
});
