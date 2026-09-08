/**
 * `GeoEligibilityRegistry` — step 2 of the PDD §6 pipeline.
 *
 * The same four properties `mode-eligibility.test.ts` pins for step 3, plus the
 * one that differs: a hook may claim *every* key rather than a listed set,
 * because a rules engine whose rows name their own capabilities cannot
 * enumerate them at boot.
 */

import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { FeatureKey } from '@jeiger/contracts';

import { GeoEligibilityRegistry } from '../../../src/modules/entitlement/geo/geo-eligibility.registry.js';
import type { GeoEligibilityHook } from '../../../src/modules/entitlement/geo/geo-eligibility.types.js';

function hook(
  name: string,
  eligible: boolean | (() => Promise<boolean>),
  gates?: readonly FeatureKey[],
): GeoEligibilityHook {
  return {
    name,
    ...(gates === undefined ? {} : { gates }),
    eligible: typeof eligible === 'boolean' ? async () => eligible : eligible,
  };
}

describe('a key nothing claims', () => {
  it('is eligible, with no hook called at all', async () => {
    // Most of the catalogue is available everywhere and gated by a plan
    // instead; requiring every key to be claimed would mean fifty entries whose
    // only job is to say "yes".
    const registry = new GeoEligibilityRegistry();
    const called = vi.fn(async () => false);
    registry.register(hook('geo', called, ['rps.challenge']));

    expect(await registry.eligible('gift.send', {})).toEqual({ eligible: true });
    expect(called).not.toHaveBeenCalled();
  });
});

describe('claiming', () => {
  it('lets a hook claim every key by omitting `gates`', async () => {
    const registry = new GeoEligibilityRegistry();
    registry.register(hook('rules', false));

    expect(registry.hooksGating('gift.send')).toEqual(['rules']);
    expect((await registry.eligible('gift.send', {})).eligible).toBe(false);
  });

  it('confines a hook that lists its gates', () => {
    const registry = new GeoEligibilityRegistry();
    registry.register(hook('geo', true, ['event.create.date']));

    expect(registry.hooksGating('event.create.date')).toEqual(['geo']);
    expect(registry.hooksGating('gift.send')).toEqual([]);
  });

  it('replaces rather than duplicates when a module registers twice', () => {
    // A test that rebuilds the module graph must not accumulate hooks.
    const registry = new GeoEligibilityRegistry();
    registry.register(hook('rules', true));
    registry.register(hook('rules', false));

    expect(registry.hooksGating('gift.send')).toEqual(['rules']);
  });
});

describe('combination', () => {
  it('requires every claiming hook to pass', async () => {
    // AND, not OR: adding a second restriction has to restrict.
    const registry = new GeoEligibilityRegistry();
    registry.register(hook('rules', true));
    registry.register(hook('geo', false));

    expect(await registry.eligible('gift.send', {})).toEqual({ eligible: false, hook: 'geo' });
  });

  it('stops at the first refusal', async () => {
    const registry = new GeoEligibilityRegistry();
    const second = vi.fn(async () => true);
    registry.register(hook('rules', false));
    registry.register(hook('geo', second));

    await registry.eligible('gift.send', {});
    expect(second).not.toHaveBeenCalled();
  });

  it('names the hook that refused', async () => {
    const registry = new GeoEligibilityRegistry();
    registry.register(hook('eligibility_rules', false));

    expect((await registry.eligible('gift.send', {})).hook).toBe('eligibility_rules');
  });
});

describe('failure', () => {
  it('denies when a hook throws, and says so at error level', async () => {
    // Fail closed. An availability rule that fails open during a database blip
    // is an availability rule that does not exist.
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const registry = new GeoEligibilityRegistry();
    registry.register(hook('rules', () => Promise.reject(new Error('the database is on fire'))));

    expect(await registry.eligible('gift.send', {})).toEqual({ eligible: false, hook: 'rules' });
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe('the context', () => {
  it('carries everything a hook could need to decide', async () => {
    const registry = new GeoEligibilityRegistry();
    const seen: unknown[] = [];
    registry.register({
      name: 'rules',
      eligible: async (featureKey, context) => {
        seen.push({ featureKey, context });
        return true;
      },
    });

    await registry.eligible('event.create.date', {
      userId: 'u1',
      country: 'DE',
      city: 'Berlin',
      ageYears: 17,
    });

    expect(seen).toEqual([
      {
        featureKey: 'event.create.date',
        context: { userId: 'u1', country: 'DE', city: 'Berlin', ageYears: 17 },
      },
    ]);
  });
});
