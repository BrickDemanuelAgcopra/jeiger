import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { FundraisingProgress } from '../src/components/fundraising-progress.js';

/** The totals bar (`RSVP-5`, TASK-103c). */
describe('FundraisingProgress', () => {
  const base = {
    raised: '£420.00 raised',
    goal: 'of £1,000.00',
    percentLabel: '42%',
    label: 'Raised towards the goal',
  };

  it('is a named progress element, so the share is announced', () => {
    render(<FundraisingProgress {...base} value={42} />);
    const bar = screen.getByRole('progressbar', { name: 'Raised towards the goal' });
    expect(bar).toHaveAttribute('value', '42');
    expect(bar).toHaveAttribute('max', '100');
  });

  it('prints the figures as well as drawing the bar', () => {
    render(<FundraisingProgress {...base} value={42} facts={['12 donors']} />);
    expect(screen.getByText('£420.00 raised')).toBeInTheDocument();
    expect(screen.getByText('of £1,000.00')).toBeInTheDocument();
    expect(screen.getByText('42%')).toBeInTheDocument();
    expect(screen.getByText('12 donors')).toBeInTheDocument();
  });

  it('draws a passed goal as full while the label still says how far past it is', () => {
    render(<FundraisingProgress {...base} value={140} percentLabel="140%" />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('value', '100');
    expect(screen.getByText('140%')).toBeInTheDocument();
  });
});
