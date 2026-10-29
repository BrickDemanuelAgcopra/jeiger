/**
 * TASK-182 · `ReactionIcon` animates a Like or a Wishlist only when it turns
 * on under the person's hand — never on first render, so a feed of liked cards
 * does not pop on load — and the motion itself is CSS under
 * `prefers-reduced-motion: no-preference` (`tokens.css`, `.jg-reaction`).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { ReactionIcon } from '../src/components/reaction-icon.js';

afterEach(cleanup);

const fill = (container: HTMLElement) => container.querySelector('.jg-reaction-fill');
const dots = (container: HTMLElement) => container.querySelectorAll('.jg-burst > span');

describe('ReactionIcon', () => {
  it('draws a liked heart still on first render', () => {
    const { container } = render(<ReactionIcon kind="like" active />);
    expect(container.querySelector('[data-active]')).not.toBeNull();
    expect(fill(container)).not.toHaveAttribute('data-pop');
    expect(dots(container)).toHaveLength(0);
  });

  it('pops and bursts six dots when a like turns on', () => {
    const { container, rerender } = render(<ReactionIcon kind="like" active={false} />);
    rerender(<ReactionIcon kind="like" active />);
    expect(fill(container)).toHaveAttribute('data-pop');
    expect(dots(container)).toHaveLength(6);
  });

  it('fades without a burst when it turns off', () => {
    const { container, rerender } = render(<ReactionIcon kind="like" active={false} />);
    rerender(<ReactionIcon kind="like" active />);
    rerender(<ReactionIcon kind="like" active={false} />);
    expect(container.querySelector('[data-active]')).toBeNull();
    expect(fill(container)).not.toHaveAttribute('data-pop');
    expect(dots(container)).toHaveLength(0);
  });

  it('sweeps a bookmark with no burst', () => {
    const { container, rerender } = render(<ReactionIcon kind="wishlist" active={false} />);
    rerender(<ReactionIcon kind="wishlist" active />);
    expect(fill(container)).toHaveAttribute('data-pop');
    expect(dots(container)).toHaveLength(0);
  });

  it('is decoration: the control around it carries the name', () => {
    const { container } = render(<ReactionIcon kind="like" active={false} />);
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
  });
});

describe('the reaction motion (tokens.css)', () => {
  const css = readFileSync(join(import.meta.dirname, '../src/styles/tokens.css'), 'utf8');
  const block = (name: string) => {
    const start = css.indexOf(`@keyframes ${name}`);
    return css.slice(start, css.indexOf('\n}\n', start));
  };

  it('animates transform and opacity only', () => {
    for (const name of ['jg-like-pop', 'jg-burst', 'jg-fill-sweep']) {
      const properties = [...block(name).matchAll(/^\s+([a-z-]+):/gmu)].map((match) => match[1]);
      expect(properties.length, name).toBeGreaterThan(0);
      for (const property of properties) expect(['transform', 'opacity']).toContain(property);
    }
  });

  it('runs no reaction or star motion unless motion is allowed', () => {
    for (const rule of [
      'animation: jg-like-pop',
      'animation: jg-burst',
      'animation: jg-fill-sweep',
    ]) {
      const at = css.indexOf(rule);
      const media = css.lastIndexOf('@media (prefers-reduced-motion: no-preference)', at);
      expect(media, rule).toBeGreaterThan(-1);
      // No closing of that media block between it and the rule.
      expect(css.slice(media, at).includes('\n}\n'), rule).toBe(false);
    }
  });

  it('keeps every reaction within 300 ms', () => {
    for (const match of css.matchAll(/animation: jg-(?:like-pop|burst|fill-sweep) (\d+)ms/gu)) {
      expect(Number(match[1])).toBeLessThanOrEqual(300);
    }
  });

  // TASK-183: `review.rating_scale_max` may exceed 5, and at 30 ms a star the
  // last one's fill would end past 300 ms. The step is capped from the count.
  it('fills the last star within 300 ms on any scale', () => {
    const start = css.indexOf('.jg-star-fill {', css.indexOf('.jg-star-fill {') + 1);
    const rule = css.slice(start, css.indexOf('\n  }\n', start));
    const fillMs = Number(/opacity (\d+)ms/u.exec(rule)?.[1]);
    const delay = /min\((\d+)ms, (\d+)ms \/ max\(var\(--jg-star-count, 5\) - 1, 1\)\)/u.exec(rule);
    expect(delay, rule).not.toBeNull();
    const [cap, budget] = [Number(delay?.[1]), Number(delay?.[2])];
    for (const count of [1, 2, 5, 6, 7, 10, 20]) {
      const step = Math.min(cap, budget / Math.max(count - 1, 1));
      expect(fillMs + (count - 1) * step, `${count} stars`).toBeLessThanOrEqual(300);
    }
    // Five stars keep the 30 ms step TASK-182 shipped.
    expect(Math.min(cap, budget / 4)).toBe(30);
  });
});
