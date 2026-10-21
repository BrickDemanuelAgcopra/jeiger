/**
 * The root layout's inline script (`components/theme-script.tsx`).
 *
 * - It carries the request's nonce, and hands that nonce — read from itself,
 *   never written into it — to `react-style-singleton`, so an opened Radix
 *   dialog's scroll-lock `<style>` is nonced (TASK-104b found every dialog
 *   reporting a `style-src-elem` violation).
 * - It still applies a stored theme, and a missing nonce changes nothing.
 * - With nothing stored it writes dark, whatever the OS prefers (TASK-117s),
 *   and so it does when reading storage throws (TASK-117s PR-2).
 */

import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ThemeScript } from '@/components/theme-script';

type NonceWindow = Window & { __webpack_nonce__?: string };

function run(nonce: string | undefined): void {
  const { container } = render(<ThemeScript nonce={nonce} />);
  const script = container.querySelector('script');
  expect(script).not.toBeNull();
  // jsdom does not execute it; run its text with itself as the current script.
  Object.defineProperty(document, 'currentScript', { value: script, configurable: true });
  try {
    // oxlint-disable-next-line no-new-func -- running the literal under test is the point.
    new Function(script?.textContent ?? '')();
  } finally {
    Object.defineProperty(document, 'currentScript', { value: null, configurable: true });
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  delete (window as NonceWindow).__webpack_nonce__;
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

describe('ThemeScript', () => {
  it('leaves its own nonce where the style injector looks for it', () => {
    run('abc123');
    expect((window as NonceWindow).__webpack_nonce__).toBe('abc123');
  });

  it('writes nothing from the request into the script itself', () => {
    const { container } = render(<ThemeScript nonce="abc123" />);
    expect(container.querySelector('script')?.textContent).not.toContain('abc123');
  });

  it('sets nothing without a nonce, and still applies a stored theme', () => {
    localStorage.setItem('jg-theme', 'dark');
    run(undefined);
    expect((window as NonceWindow).__webpack_nonce__).toBeUndefined();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('writes dark when nothing is stored', () => {
    run('abc123');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('keeps a stored light choice', () => {
    localStorage.setItem('jg-theme', 'light');
    run('abc123');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it('writes dark when reading the stored choice throws (TASK-117s PR-2)', () => {
    // Blocked site data and some private modes refuse the read itself.
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    });
    run('abc123');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    // The nonce half is its own `try`, so it still ran.
    expect((window as NonceWindow).__webpack_nonce__).toBe('abc123');
  });

  it('reads anything else as dark', () => {
    localStorage.setItem('jg-theme', 'sepia');
    run('abc123');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });
});
