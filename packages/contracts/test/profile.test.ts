import { describe, expect, it } from 'vitest';

import { configKey, parseConfigValue } from '../src/config-keys.js';
import { DOMAIN_EVENT_NAMES, DomainEventNameSchema } from '../src/domain-events.js';
import { DENY_REASONS } from '../src/entitlement.js';
import {
  DatingModeOffEffectsSchema,
  DatingModeResponseSchema,
  DatingModeUpdateRequestSchema,
  USER_MODES,
  UserModeSchema,
} from '../src/profile.js';

const iso = '2026-09-07T12:00:00.000Z';

const effects = {
  hiddenFromCandidates: true,
  pauseMatchTimers: true,
  chatsReadable: true,
  chatsWritable: false,
};

describe('Date Mode (AUTH-5)', () => {
  it('states the three effects the P11 prompt names, plus the one it does not', () => {
    expect(configKey('dating.mode_off_effects')?.default).toEqual(effects);
  });

  it('keeps the effects a closed shape, so a typo is a refused config write', () => {
    expect(DatingModeOffEffectsSchema.parse(effects)).toEqual(effects);
    expect(
      parseConfigValue('dating.mode_off_effects', { ...effects, hideChats: true }).success,
    ).toBe(false);
    const { chatsWritable: _dropped, ...incomplete } = effects;
    expect(parseConfigValue('dating.mode_off_effects', incomplete).success).toBe(false);
  });

  it('tells a settings screen why the toggle cannot move without a failed request', () => {
    const response = {
      enabled: false,
      canEnable: false,
      blockedReason: 'phone_unverified' as const,
      changedAt: null,
      offEffects: effects,
    };
    expect(DatingModeResponseSchema.parse(response)).toEqual(response);
    expect(
      DatingModeResponseSchema.parse({
        ...response,
        enabled: true,
        canEnable: true,
        blockedReason: null,
        changedAt: iso,
      }).blockedReason,
    ).toBeNull();
  });

  it('takes nothing but the boolean on the way in', () => {
    expect(DatingModeUpdateRequestSchema.parse({ enabled: true }).enabled).toBe(true);
    // A client must not be able to state *why* it may enable the mode.
    expect(
      DatingModeUpdateRequestSchema.safeParse({ enabled: true, phoneVerified: true }).success,
    ).toBe(false);
  });
});

describe('modes and the can() pipeline', () => {
  it('is a closed set, matching the PDD §6 "mode" step it feeds', () => {
    // Three: `category` since P16 for TAX-4's per-category eligibility — the
    // other example PDD §6 gives for this step — and `restriction` since P25,
    // which is feature map §31's "restrict … event creation" arriving at the
    // same step because a restricted account must be refused *before* the plan
    // step turns the refusal into an upgrade prompt.
    expect(USER_MODES).toEqual(['dating', 'category', 'restriction', 'verification']);
    expect(UserModeSchema.safeParse('venue').success).toBe(false);
    expect(DENY_REASONS).toContain('mode');
  });

  it('publishes a mode change as a domain event rather than a service call', () => {
    expect(DOMAIN_EVENT_NAMES).toContain('user.mode_changed');
    expect(DomainEventNameSchema.parse('user.mode_changed')).toBe('user.mode_changed');
  });
});
