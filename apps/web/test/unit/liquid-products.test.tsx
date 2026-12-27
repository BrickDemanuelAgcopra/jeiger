/**
 * TASK-306 · the product pictures around the sign-up form.
 *
 * - Three at a time, in three shapes and three sizes, and the next set is three
 *   other products.
 * - They can be put away, and are kept away; with reduced motion one set stays
 *   still and there is nothing to put away.
 * - A picture that does not load is never shown.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LiquidProducts } from '@/components/auth/liquid-products';

import en from '../../messages/en.json';

const picture = (id: string) => ({
  id,
  small: { url: `https://cdn.test/${id}`, width: 320 },
  large: { url: `https://cdn.test/${id}`, width: 640 },
});
const PICTURES = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => picture(id));

let reduced = false;
let broken: readonly string[] = [];

class FakeImage {
  src = '';
  async decode(): Promise<void> {
    if (broken.some((id) => this.src.endsWith(`/${id}`))) throw new Error('broken');
  }
}

const drawn = (): SVGSVGElement[] => [
  ...document.querySelectorAll<SVGSVGElement>('[data-slot="liquid-picture"]'),
];
const products = (): (string | null)[] =>
  drawn().map((svg) => svg.querySelector('image')?.getAttribute('href') ?? null);
const pass = async (ms: number): Promise<void> => {
  await act(async () => vi.advanceTimersByTimeAsync(ms));
};

async function draw(): Promise<void> {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <div data-slot="auth-shell">
        <main>
          <LiquidProducts pictures={PICTURES} />
        </main>
      </div>
    </NextIntlClientProvider>,
  );
  await pass(0);
}

beforeEach(() => {
  reduced = false;
  broken = [];
  vi.useFakeTimers();
  vi.stubGlobal('Image', FakeImage);
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }));
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function box(
    this: Element,
  ) {
    return this.tagName === 'MAIN' ? new DOMRect(496, 160, 448, 700) : new DOMRect(0, 0, 1440, 900);
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('LiquidProducts', () => {
  it('shows three at a time in different shapes and sizes, then three others', async () => {
    await draw();
    const first = products();
    expect(new Set(first).size).toBe(3);
    expect(new Set(drawn().map((svg) => svg.dataset['kind'])).size).toBe(3);
    expect(new Set(drawn().map((svg) => svg.getAttribute('width'))).size).toBe(3);

    // Still there while the third second runs out, replaced once they have left.
    await pass(3_600);
    expect(products()).toEqual(first);
    await pass(1_000);
    expect(products()).toHaveLength(3);
    expect(products().filter((href) => first.includes(href))).toEqual([]);
  });

  it('can be put away, and brought back', async () => {
    await draw();
    fireEvent.click(screen.getByRole('button', { name: 'Hide pictures' }));
    await pass(10_000);
    expect(drawn()).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Show pictures' }));
    await pass(0);
    expect(drawn()).toHaveLength(3);
  });

  it('holds one still set for somebody who asked for less motion', async () => {
    reduced = true;
    await draw();
    const first = products();
    expect(first).toHaveLength(3);
    expect(screen.queryByRole('button')).toBeNull();
    await pass(20_000);
    expect(products()).toEqual(first);
  });

  it('never shows a picture that did not load', async () => {
    broken = ['a', 'b'];
    await draw();
    for (let set = 0; set < 4; set += 1) {
      expect(products()).not.toContain('https://cdn.test/a');
      expect(products()).not.toContain('https://cdn.test/b');
      await pass(4_600);
    }
  });
});
