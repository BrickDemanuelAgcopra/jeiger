import { describe, expect, it } from 'vitest';
import {
  CONFIG_KEYS,
  CONFIG_KEYS_WITHOUT_DEFAULT,
  ConfigKeySchema,
  configKey,
  parseConfigValue,
} from '../src/config-keys.js';

describe('CONFIG_KEYS', () => {
  it('contains no duplicate keys', () => {
    const keys = CONFIG_KEYS.map((definition) => definition.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('covers all sixteen PDD §21 keys', () => {
    for (const key of [
      'rps.best_of',
      'rps.cycle_minutes',
      'rps.reminders',
      'rps.double_no_pick',
      'rps.outage_grace_minutes',
      'rps.render_mode',
      'event.max_participants',
      'event.counter_proposal_max_rounds',
      'event.invite_expiry_hours',
      'event.charge_at',
      'event.counter.auto_reverify_venue',
      'date_event.require_match',
      'costshare.pct_steps',
      'gift.expiry_days',
      'masonry_featured_ratio',
      'venue.request_on_send',
    ]) {
      expect(configKey(key), `${key} is missing from the catalogue`).toBeDefined();
    }
  });

  it('covers the dating rules feature map §38 names', () => {
    for (const key of [
      'match.default_expiry_hours',
      'match.extend_hours',
      'match.extend_limit',
      'discover.recommended_count',
    ]) {
      expect(configKey(key), `${key} is missing from the catalogue`).toBeDefined();
    }
  });

  it('cites a source for every key', () => {
    for (const definition of CONFIG_KEYS) {
      expect(definition.source, definition.key).not.toBe('');
    }
  });

  it('carries every documented default from PDD §21', () => {
    expect(configKey('rps.best_of')?.default).toBe(3);
    expect(configKey('rps.cycle_minutes')?.default).toBe(30);
    expect(configKey('rps.reminders')?.default).toEqual([10, 1]);
    expect(configKey('rps.double_no_pick')?.default).toBe('replay');
    expect(configKey('event.max_participants')?.default).toBe(50);
    expect(configKey('event.counter_proposal_max_rounds')?.default).toBe(3);
    expect(configKey('event.invite_expiry_hours')?.default).toBe(72);
    expect(configKey('event.charge_at')?.default).toBe('on_confirm');
    expect(configKey('date_event.require_match')?.default).toBe(true);
    expect(configKey('event.counter.auto_reverify_venue')?.default).toBe(false);
    expect(configKey('venue.request_on_send')?.default).toBe(false);
    expect(configKey('gift.expiry_days')?.default).toBe(90);
    expect(configKey('costshare.pct_steps')?.default).toEqual([
      10, 20, 30, 40, 50, 60, 70, 80, 90, 100,
    ]);
  });

  it('validates every declared default against its own schema', () => {
    for (const definition of CONFIG_KEYS) {
      if (definition.default === undefined) continue;
      const parsed = definition.schema.safeParse(definition.default);
      expect(parsed.success, `${definition.key} default does not satisfy its schema`).toBe(true);
    }
  });

  it('leaves undefaulted only the keys the documents give no value for', () => {
    // PRD §12 question 7: feature map §15 says "extend (+72h, limit)" and PDD
    // §10 names `dating.weights` without stating either number. Picking one
    // here would ship an answer to an open product question.
    expect(CONFIG_KEYS_WITHOUT_DEFAULT.toSorted()).toEqual([
      'dating.weights',
      'match.extend_limit',
    ]);
  });
});

describe('ConfigKeySchema', () => {
  it('accepts a catalogued key and rejects anything else', () => {
    expect(ConfigKeySchema.parse('rps.best_of')).toBe('rps.best_of');
    expect(ConfigKeySchema.safeParse('rps.best_of_seven').success).toBe(false);
  });
});

describe('parseConfigValue', () => {
  it('accepts a well-typed administrator value', () => {
    expect(parseConfigValue('rps.cycle_minutes', 45).success).toBe(true);
    expect(parseConfigValue('rps.render_mode', '2d').success).toBe(true);
  });

  it('rejects a value of the wrong type or outside the allowed set', () => {
    expect(parseConfigValue('rps.cycle_minutes', '45').success).toBe(false);
    expect(parseConfigValue('rps.cycle_minutes', 0).success).toBe(false);
    expect(parseConfigValue('rps.render_mode', 'vr').success).toBe(false);
  });

  it('rejects an even rps.best_of, which could not resolve a match', () => {
    expect(parseConfigValue('rps.best_of', 4).success).toBe(false);
    expect(parseConfigValue('rps.best_of', 5).success).toBe(true);
  });

  it('rejects any value for a key outside the catalogue', () => {
    expect(parseConfigValue('rps.allow_client_results', true).success).toBe(false);
  });
});
