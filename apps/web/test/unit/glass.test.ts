import { cardVariants } from '@jeiger/ui';
import { describe, expect, it } from 'vitest';

import { GLASS_SURFACE, glassPanel, NESTED_GLASS_IS_OUTLINE } from '@/lib/glass';

/**
 * TASK-117u: the consumer pages' floating glass is the kit's `Card
 * variant="glass"` surface and nothing else (ADR-012 "Floating glass").
 */
describe('glassPanel', () => {
  const kit = cardVariants({ variant: 'glass' }).split(/\s+/);

  it('is the kit glass card without its flex layout', () => {
    const surface = GLASS_SURFACE.split(' ');
    expect(surface).toEqual(kit.filter((name) => name !== 'flex' && name !== 'flex-col'));
    // Liquid glass v3 (ADR-012 §6): the outline, the specular rim, the lens,
    // the inner light and the rounder glass radius are part of the surface.
    for (const name of [
      'bg-glass',
      'border-glass-border',
      'jg-glass',
      'bg-(image:--gradient-glass-lens)',
      // The inner light and drop, baked into the frame (TASK-117u4).
      'jg-glass-frame',
      'rounded-glass',
    ]) {
      expect(surface).toContain(name);
    }
    // In the page's flow, so no backdrop filter (TASK-117u4).
    expect(surface.filter((name) => name.includes('backdrop-'))).toEqual([]);
  });

  it('keeps the panel’s own classes after the surface, and the panel wins a conflict', () => {
    const classes = glassPanel('flex flex-col gap-3 p-4', false, 'text-foreground-muted').split(
      ' ',
    );
    expect(classes).toContain('flex-col');
    expect(classes).toContain('p-4');
    expect(classes).toContain('text-foreground-muted');
    expect(classes).not.toContain('text-foreground');
  });

  it('names no solid page surface', () => {
    expect(glassPanel('p-4').split(' ')).not.toContain('bg-surface');
  });

  it('drops back to an outline inside another glass panel (no glass in glass)', () => {
    const classes = glassPanel('p-4').split(' ');
    for (const name of NESTED_GLASS_IS_OUTLINE.split(' ')) expect(classes).toContain(name);
    expect(classes).toContain('[.bg-glass_&]:bg-transparent');
    expect(classes).toContain('[.bg-glass_&]:before:hidden');
  });
});
