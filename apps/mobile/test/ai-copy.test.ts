/**
 * The AI copy tables (P84f).
 *
 * The typecheck already makes each `denied` table total against
 * `AI_DENIAL_STEPS`; this sweeps the **runtime** list, which is what catches a
 * step added to the contracts while this app is built from a stale `dist`.
 *
 * It also holds the two event families to having no denial table at all. That
 * absence is the quota posture, not an oversight: `event.ai_generate` is spent
 * by the guard before a model is asked, so a per-step upgrade notice there
 * would be a third outcome the route cannot produce.
 */

import { AI_DENIAL_STEPS } from '@jeiger/contracts';

import {
  AI_DESCRIPTION_COPY,
  AI_PLAN_COPY,
  GIFT_IDEAS_COPY,
  PROFILE_INSIGHTS_COPY,
} from '@/lib/ai/copy';

describe('the denial tables', () => {
  it.each([
    ['gift ideas', GIFT_IDEAS_COPY.denied],
    ['profile insights', PROFILE_INSIGHTS_COPY.denied],
  ])('%s has a sentence for every step and no key beyond them', (_name, table) => {
    expect(Object.keys(table).toSorted()).toEqual([...AI_DENIAL_STEPS].toSorted());
    for (const sentence of Object.values(table)) expect(sentence.length).toBeGreaterThan(0);
  });

  it('names no plan, because PDD §6 words a refusal by its step', () => {
    const sentences = [
      ...Object.values(GIFT_IDEAS_COPY.denied),
      ...Object.values(PROFILE_INSIGHTS_COPY.denied),
    ].join(' ');
    expect(sentences).not.toMatch(/premium|plus|pro\b/iu);
  });

  it('gives the quota-gated event family no denial table at all', () => {
    expect(AI_DESCRIPTION_COPY).not.toHaveProperty('denied');
    expect(AI_PLAN_COPY).not.toHaveProperty('denied');
    // One sentence each instead, for every way the route can refuse.
    expect(AI_DESCRIPTION_COPY.failed.length).toBeGreaterThan(0);
    expect(AI_PLAN_COPY.failed.length).toBeGreaterThan(0);
  });
});
