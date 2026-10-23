import { describe, expect, it } from 'vitest';

import {
  AA_TEXT,
  GATED_TEXT,
  OPEN_TEXT,
  failingRows,
  webContrastRows,
  type ContrastRow,
} from '../src/glass-contrast.js';
import { jeigerTokens } from '../src/tailwind-preset.js';

/**
 * TASK-117v, the prod reviewer's gate on PR #123: every text token and every
 * glass label passes WCAG 2.1 AA (1.4.3, 4.5:1) on the page, in a glass panel,
 * in a nested panel and on the solid fallback, over every glow and over the
 * three glows' peaks stacked, in both themes. The phone's rows are gated in
 * `packages/ui-native/test/glass-contrast.test.ts` (they need its platform
 * alphas). `docs/evidence/task-117u-glass-final/contrast.mjs` prints the table.
 */

const rows = webContrastRows();
const describeRow = (row: ContrastRow) =>
  `${row.theme} ${row.placement} / ${row.ground} / ${row.text}: ${row.ratio.toFixed(2)} ${row.where}`;

describe('AA on glass (web)', () => {
  it('passes 4.5:1 on every gated row, both themes', () => {
    expect(failingRows(rows).map(describeRow)).toStrictEqual([]);
  });

  it('covers every neutral text token on every placement and ground, and every label', () => {
    for (const theme of ['dark', 'light'] as const) {
      const text = rows.filter((row) => row.theme === theme && row.kind === 'text');
      for (const token of GATED_TEXT) {
        const placements = new Set(
          text.filter((row) => row.text === token).map((row) => row.placement),
        );
        expect([...placements].toSorted()).toStrictEqual([
          'glass panel',
          'nested outline panel',
          'page',
          'solid surface',
          'solid surface-muted',
        ]);
        const grounds = new Set(
          text
            .filter((row) => row.text === token && row.placement === 'page')
            .map((row) => row.ground),
        );
        expect(grounds).toContain('canvas');
        expect(grounds).toContain('glows at their peaks, stacked');
        expect(grounds.size).toBe(6);
      }
      const labels = rows.filter((row) => row.theme === theme && row.kind === 'label');
      // 18 plates x 6 grounds x 2 placements, plus the six opaque fallbacks.
      expect(labels).toHaveLength(18 * 6 * 2 + 6);
    }
    expect(rows.every((row) => row.minimum === AA_TEXT)).toBe(true);
  });

  it('reports the status colours used as text, but does not gate them (PRD §12 q1234)', () => {
    const open = rows.filter((row) => !row.gated);
    expect(new Set(open.map((row) => row.text))).toStrictEqual(new Set(OPEN_TEXT));
    expect(open.every((row) => row.kind === 'text')).toBe(true);
  });

  it('fails a variant that would not pass, so the gate is not vacuous', () => {
    // The shipped TASK-117u4 dark `foreground-subtle` (regolith-500) and glows.
    const shipped = structuredClone(jeigerTokens) as unknown as {
      semantic: { dark: Record<string, string> };
      gradient: { dark: Record<string, string> };
    };
    shipped.semantic.dark['foreground-subtle'] = 'var(--color-regolith-500)';
    const failing = failingRows(webContrastRows(shipped as unknown as typeof jeigerTokens));
    expect(failing.some((row) => row.text === 'foreground-subtle' && row.ground === 'canvas')).toBe(
      true,
    );
  });
});
