/**
 * Dark is the first screen on every surface, whatever the OS prefers (the
 * owner's call, TASK-117t, ADR-012). The root layout writes it on `<html>`:
 * `data-theme="dark"` is what the preset's light blocks are guarded against,
 * and the viewport's `colorScheme` keeps scrollbars and form controls dark.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const layout = readFileSync(resolve(import.meta.dirname, '../../src/app/layout.tsx'), 'utf8');

describe('root layout theme', () => {
  it('pins data-theme="dark" on <html>', () => {
    expect(layout).toMatch(/<html[^>]*\sdata-theme="dark"[^>]*>/);
  });

  it('declares a dark-only colour scheme', () => {
    expect(layout).toMatch(/colorScheme: 'dark',/);
    expect(layout).not.toMatch(/colorScheme: 'light dark'/);
  });
});
