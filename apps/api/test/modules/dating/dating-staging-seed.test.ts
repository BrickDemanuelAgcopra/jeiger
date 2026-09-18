/**
 * The dating staging seed writes nothing and says why (P66 · `DATE-1`; PRD §12 q7, q372).
 */

import { describe, expect, it } from 'vitest';

import { DatingStagingSeedContributor } from '../../../src/modules/dating/swipes/dating-staging-seed.contributor.js';

describe('DatingStagingSeedContributor', () => {
  it('registers itself and reports the like quota as deferred rather than inventing a number', async () => {
    const registered: unknown[] = [];
    const contributor = new DatingStagingSeedContributor({
      register: (entry: unknown) => registered.push(entry),
    } as never);
    contributor.onModuleInit();
    expect(registered).toEqual([contributor]);

    const outcome = await contributor.seed();
    expect(outcome.written).toEqual({ config: 0 });
    expect(Object.keys(outcome.deferred ?? {})).toEqual([
      'dating.daily_like_quota',
      // P67.
      'match.extend_limit',
      'match.expiring_notice_hours',
      // P68: Spotlight's two numbers (PRD §12 q390).
      'dating.spotlight_minutes',
      'dating.spotlight_multiplier',
    ]);
    expect(outcome.deferred?.['dating.daily_like_quota']).toContain('dating.likes.unlimited');
  });
});
