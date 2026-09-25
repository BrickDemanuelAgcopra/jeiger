import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { BarChart, BreakdownBars } from '../src/components/bar-chart.js';

/**
 * The dashboard's charts (P89). Two properties matter more than the look:
 * an unmeasured day is **not** a zero-height bar, and the same numbers are
 * in a table a screen reader can read.
 */

const COLUMNS = { label: 'Day', value: 'Views' };

describe('BarChart', () => {
  it('draws an unmeasured day as a tick, a zero as nothing, and scales to the peak', () => {
    const { container } = render(
      <BarChart
        title="Page views"
        points={[
          { key: 'a', label: 'Sep 1', value: 10, display: '10' },
          { key: 'b', label: 'Sep 2', value: null, display: null },
          { key: 'c', label: 'Sep 3', value: 0, display: '0' },
          { key: 'd', label: 'Sep 4', value: 5, display: '5' },
        ]}
        unmeasuredLabel="Not measured"
        tableLabel="Show as a table"
        columns={COLUMNS}
      />,
    );

    const bars = [...container.querySelectorAll<HTMLElement>('[data-value]')];
    expect(bars.map((bar) => bar.dataset.value)).toEqual(['10', '0', '5']);
    expect(bars.map((bar) => bar.style.height)).toEqual([
      'max(2px, 100.00%)',
      '0px',
      'max(2px, 50.00%)',
    ]);
    expect(container.querySelectorAll('.border-dashed')).toHaveLength(1);
    expect(container.querySelector('[title="Sep 2: Not measured"]')).not.toBeNull();
  });

  it('is named by its title and readable as a table', () => {
    render(
      <BarChart
        title="Page views"
        points={[
          { key: 'a', label: 'Sep 1', value: 3, display: '3' },
          { key: 'b', label: 'Sep 2', value: null, display: null },
        ]}
        unmeasuredLabel="Not measured"
        tableLabel="Show as a table"
        columns={COLUMNS}
      />,
    );

    expect(screen.getByRole('figure', { name: 'Page views' })).toBeInTheDocument();
    const table = screen.getByRole('table', { hidden: true });
    expect(within(table).getByText('Not measured')).toBeInTheDocument();
    expect(within(table).getByText('3')).toBeInTheDocument();
  });
});

describe('BreakdownBars', () => {
  it('labels every row in text and says so when there are none', () => {
    const { rerender } = render(
      <BreakdownBars
        title="By source"
        rows={[
          { key: 'search', label: 'Search', value: 4, display: '4' },
          { key: 'feed', label: 'Feed', value: 2, display: '2' },
        ]}
        emptyLabel="Nothing yet"
      />,
    );
    expect(screen.getByText('Search')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();

    rerender(<BreakdownBars title="By source" rows={[]} emptyLabel="Nothing yet" />);
    expect(screen.getByText('Nothing yet')).toBeInTheDocument();
  });
});
