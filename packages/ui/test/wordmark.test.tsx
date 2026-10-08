import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Wordmark } from '../src/components/wordmark.js';

describe('Wordmark', () => {
  it('draws JEIGER by default, the tile hidden from screen readers', () => {
    render(<Wordmark data-testid="mark" />);
    const mark = screen.getByTestId('mark');
    expect(mark).toHaveTextContent('JJEIGER');
    expect(mark.querySelector('[aria-hidden="true"]')).toHaveTextContent(/^J$/u);
  });

  it("draws a white-label brand's name, the tile its first letter or digit (TASK-107g)", () => {
    render(<Wordmark data-testid="mark" name="northwind Market" />);
    const mark = screen.getByTestId('mark');
    expect(mark.querySelector('[aria-hidden="true"]')).toHaveTextContent(/^N$/u);
    expect(mark).toHaveTextContent('northwind Market');
    expect(mark).not.toHaveTextContent('JEIGER');
  });

  it.each([
    ['  ¡Ñandú Club!', 'Ñ'],
    ['7 Lakes', '7'],
    ['…', 'J'],
  ])('%s → tile %s', (name, tile) => {
    render(<Wordmark data-testid="mark" name={name} />);
    expect(screen.getByTestId('mark').querySelector('[aria-hidden="true"]')).toHaveTextContent(
      new RegExp(`^${tile}$`, 'u'),
    );
  });

  it('keeps the name for screen readers when only the tile is drawn', () => {
    render(<Wordmark data-testid="mark" variant="mark" name="Northwind" />);
    expect(screen.getByTestId('mark').querySelector('.sr-only')).toHaveTextContent('Northwind');
  });
});
