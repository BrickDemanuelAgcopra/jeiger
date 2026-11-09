/**
 * TASK-231: JEIGER's logo and mark. Jest's jsdom draws no SVG, so this holds
 * what a screen reader and the stylesheet see: the name said once, the
 * animation asked for only when wanted, and every gradient stop a class the
 * light theme can recolour.
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { JEIGER_LOGO_DOTS, JEIGER_LOGO_PATH, JEIGER_MARK_PATH } from '@jeiger/contracts';
import { JeigerLogo, JeigerMark } from '../src/components/jeiger-logo.js';

describe('JeigerLogo', () => {
  it('says JEIGER once and hides the drawing', () => {
    render(<JeigerLogo data-testid="logo" />);
    const logo = screen.getByTestId('logo');
    expect(logo).toHaveTextContent(/^JEIGER$/u);
    expect(logo.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(logo.querySelector('.jg-logo-stroke')).toHaveAttribute('d', JEIGER_LOGO_PATH);
    expect(logo.querySelector('.jg-logo-stroke')).toHaveAttribute('pathLength', '1');
    expect(logo.querySelectorAll('.jg-logo-dot')).toHaveLength(JEIGER_LOGO_DOTS.length);
  });

  it('asks the stylesheet to trace it only when animated', () => {
    const { rerender } = render(<JeigerLogo data-testid="logo" />);
    expect(screen.getByTestId('logo').querySelector('[data-animated]')).toBeNull();
    rerender(<JeigerLogo data-testid="logo" animated />);
    expect(screen.getByTestId('logo').querySelector('[data-animated]')).not.toBeNull();
  });

  it('strokes with stops the theme colours, and two logos keep their own gradient', () => {
    render(
      <>
        <JeigerLogo data-testid="a" />
        <JeigerLogo data-testid="b" />
      </>,
    );
    const ids = ['a', 'b'].map(
      (id) => screen.getByTestId(id).querySelector('linearGradient')?.id ?? '',
    );
    expect(new Set(ids).size).toBe(2);
    const stops = screen.getByTestId('a').querySelectorAll('stop');
    expect([...stops].map((stop) => stop.getAttribute('class'))).toEqual([
      'jg-logo-stop-0',
      'jg-logo-stop-1',
      'jg-logo-stop-2',
    ]);
  });
});

describe('JeigerMark', () => {
  it('draws the J on its tile, or without it', () => {
    const { rerender } = render(<JeigerMark data-testid="mark" />);
    const mark = screen.getByTestId('mark');
    expect(mark).toHaveTextContent(/^JEIGER$/u);
    expect(mark.querySelector('.jg-mark-tile')).not.toBeNull();
    expect(mark.querySelector(`path[d="${JEIGER_MARK_PATH}"]`)).not.toBeNull();
    rerender(<JeigerMark data-testid="mark" tile={false} />);
    expect(screen.getByTestId('mark').querySelector('.jg-mark-tile')).toBeNull();
  });
});
