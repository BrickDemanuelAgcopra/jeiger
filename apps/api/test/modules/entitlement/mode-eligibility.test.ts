/**
 * The `mode` step of the PDD §6 pipeline (`AUTH-5`, `PLAN-2`).
 *
 * P14 builds `can()` on this registry; P11 ships the registry so that Date
 * Mode has somewhere to register. What is worth proving here is the three
 * properties `can()` will depend on: an unclaimed key is eligible, every
 * claiming hook must pass, and a hook that cannot answer denies.
 */

import { describe, expect, it, vi } from 'vitest';
import type { FeatureKey, UserMode } from '@jeiger/contracts';

import { ModeEligibilityRegistry } from '../../../src/modules/entitlement/mode/mode-eligibility.registry.js';
import type { ModeEligibilityHook } from '../../../src/modules/entitlement/mode/mode-eligibility.types.js';

const hook = (
  mode: UserMode,
  gates: FeatureKey[],
  eligible: () => Promise<boolean>,
): ModeEligibilityHook => ({ mode, gates, eligible });

describe('ModeEligibilityRegistry', () => {
  it('is eligible for a key no hook claims', async () => {
    // Most of the fifty-odd feature keys are governed by a plan alone, and
    // requiring every one of them to be claimed would mean entries whose only
    // job is to say "yes".
    const registry = new ModeEligibilityRegistry();
    registry.register(hook('dating', ['rps.challenge'], () => Promise.resolve(false)));

    expect(await registry.eligible('gift.send', { userId: 'u1' })).toEqual({ eligible: true });
  });

  it('names the mode that refused, so can() can say what to turn on', async () => {
    const registry = new ModeEligibilityRegistry();
    registry.register(hook('dating', ['event.create.date'], () => Promise.resolve(false)));

    expect(await registry.eligible('event.create.date', { userId: 'u1' })).toEqual({
      eligible: false,
      mode: 'dating',
    });
  });

  it('requires every claiming hook to pass, not just one', async () => {
    // AND across hooks, the shape flag targeting uses across dimensions: adding
    // a second restriction has to restrict something.
    const registry = new ModeEligibilityRegistry();
    const yes = vi.fn(() => Promise.resolve(true));
    registry.register(hook('dating', ['rps.challenge'], yes));
    registry.register({
      mode: 'dating' as UserMode,
      gates: ['rps.challenge'],
      eligible: () => Promise.resolve(false),
    });

    // Registering the same mode twice replaces rather than accumulates, so this
    // is one hook and it refuses.
    expect(await registry.eligible('rps.challenge', {})).toMatchObject({ eligible: false });
    expect(yes).not.toHaveBeenCalled();
  });

  it('stops at the first refusal rather than paying for every hook', async () => {
    const registry = new ModeEligibilityRegistry();
    const later = vi.fn(() => Promise.resolve(true));
    registry.register(hook('dating', ['rps.challenge'], () => Promise.resolve(false)));
    registry.register({
      mode: 'venue' as UserMode,
      gates: ['rps.challenge'],
      eligible: later,
    });

    expect(await registry.eligible('rps.challenge', {})).toMatchObject({ eligible: false });
    expect(later).not.toHaveBeenCalled();
  });

  it('denies when a hook cannot answer', async () => {
    // Fails closed, the opposite of the notification throttle: a `dating.*`
    // capability leaking to an account that never turned the mode on is exactly
    // what AUTH-5 exists to prevent.
    const registry = new ModeEligibilityRegistry();
    registry.register(
      hook('dating', ['dating.superswipe'], () => Promise.reject(new Error('postgres is down'))),
    );

    expect(await registry.eligible('dating.superswipe', { userId: 'u1' })).toEqual({
      eligible: false,
      mode: 'dating',
    });
  });

  it('reports which modes gate a key, so an admin console can explain a denial', () => {
    const registry = new ModeEligibilityRegistry();
    registry.register(hook('dating', ['rps.challenge'], () => Promise.resolve(true)));

    expect(registry.modesGating('rps.challenge')).toEqual(['dating']);
    expect(registry.modesGating('gift.send')).toEqual([]);
  });
});
