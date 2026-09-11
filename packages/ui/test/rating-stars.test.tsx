import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { RatingStars } from '../src/components/rating-stars.js';

/**
 * The rating row (feature map §9, §16).
 *
 * Three properties, all of which a hand-rolled star row gets wrong:
 *
 * 1. **One announcement, not five.** A row of star glyphs announces as five
 *    images or as nothing; the sentence is what a screen reader reads.
 * 2. **The numeral is visible.** Fill alone is colour carrying meaning
 *    (WCAG 1.4.1), and it is also unreadable at a glance.
 * 3. **`null` is not zero.** `REV-1` withholds an aggregate below
 *    `review.min_reviews_for_display` and keeps the count honest, so "not
 *    enough reviews yet" has to be a state of its own.
 */

describe('RatingStars', () => {
  it('announces the value once, as a sentence', () => {
    render(<RatingStars value={4.6} count={218} />);

    expect(screen.getByText('4.6 out of 5')).toBeInTheDocument();
    // The glyph row and the visible numeral are both hidden from the
    // accessibility tree, so the sentence is the only thing read.
    expect(screen.queryAllByRole('img')).toHaveLength(0);
  });

  it('shows the numeral as well as the stars', () => {
    const { container } = render(<RatingStars value={4.6} />);

    expect(container.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(container.textContent).toContain('4.6');
  });

  it('draws a partial star by clipping rather than rounding', () => {
    const { container } = render(<RatingStars value={4.6} />);

    const widths = [...container.querySelectorAll<HTMLElement>('.overflow-hidden')].map((node) =>
      Number.parseFloat(node.style.width),
    );

    // Four full stars and one 60% one — never a rounded fifth that would
    // disagree with the `4.6` printed beside it. Compared numerically because
    // the width is `(4.6 - 4) * 100`, and binary floating point renders that
    // as `60.00000000000005%` — a true value and a brittle string.
    expect(widths).toHaveLength(5);
    expect(widths.slice(0, 4)).toEqual([100, 100, 100, 100]);
    expect(widths[4]).toBeCloseTo(60, 5);
  });

  it('renders no stars at all when the aggregate is withheld', () => {
    const { container } = render(<RatingStars value={null} count={2} emptyLabel="No rating yet" />);

    expect(container.querySelectorAll('svg')).toHaveLength(0);
    expect(screen.getByText(/No rating yet/u)).toBeInTheDocument();
    // The count is still shown: it is the honest number, and hiding it would
    // make a new listing indistinguishable from one nobody has reviewed.
    expect(container.textContent).toContain('(2)');
  });

  it('clamps rather than overflowing when a value exceeds the scale', () => {
    const { container } = render(<RatingStars value={9} max={5} />);

    expect(container.querySelectorAll('.overflow-hidden')).toHaveLength(5);
    expect(screen.getByText('5.0 out of 5')).toBeInTheDocument();
  });

  it('takes the scale and the sentence from the caller', () => {
    // `review.rating_scale_max` is a config row, and the copy is translated.
    render(<RatingStars value={8} max={10} label="{value} de {max}" />);

    expect(screen.getByText('8.0 de 10')).toBeInTheDocument();
  });
});
