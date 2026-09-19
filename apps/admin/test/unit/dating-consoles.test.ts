/**
 * The Dating consoles explain real rules (P74 · TASK-074).
 *
 * Every key a page shows is catalogued, every flag exists, every grant is a
 * feature key — and one config row has one home, so two pages cannot offer
 * the same editor and disagree about what it does.
 */

import { CONFIG_KEYS, FEATURE_KEYS, FLAG_KEYS } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { DATING_CONSOLES, RULE_EDITORS } from '@/lib/dating-consoles';
import { NAV_NODES } from '@/lib/nav';

const consoles = Object.entries(DATING_CONSOLES);

describe('DATING_CONSOLES', () => {
  const configKeys = new Set<string>(CONFIG_KEYS.map((entry) => entry.key));
  const flagKeys = new Set<string>(FLAG_KEYS.map((entry) => entry.key));
  const featureKeys = new Set<string>(FEATURE_KEYS);

  it.each(consoles)('%s names only catalogued keys, flags and grants', (_name, rules) => {
    expect(rules.keys.filter((key) => !configKeys.has(key))).toEqual([]);
    expect(rules.flags.filter((key) => !flagKeys.has(key))).toEqual([]);
    expect(rules.grants.filter((key) => !featureKeys.has(key))).toEqual([]);
  });

  it('gives every config row one home', () => {
    const all = consoles.flatMap(([, rules]) => [...rules.keys]);
    expect(all.length).toBe(new Set(all).size);
  });

  it('shows every key the P66–P71 admin views resolve, so none is explained without its editor', () => {
    const shown = new Set(consoles.flatMap(([, rules]) => [...rules.keys]));
    for (const key of [
      'dating.daily_like_quota',
      'match.default_expiry_hours',
      'match.extend_limit',
      'match.first_move_rules',
      'discover.recommended_count',
      'dating.spotlight_minutes',
      'dating.spotlight_multiplier',
      'share_date.max_contacts',
      'snooze.durations',
      'messaging.review_rules',
      'verification.photo_rules',
      'trust.location_spoof_rules',
    ]) {
      expect(shown.has(key as never), key).toBe(true);
    }
  });

  it('keys every Dating page but Bee to a built §40 node', () => {
    const built = NAV_NODES.filter((node) => node.path.startsWith('/dating/') && node.built).map(
      (node) => node.slug,
    );
    const pages = Object.keys(DATING_CONSOLES).filter(
      (name) => name !== 'match-chat' && name !== 'verification',
    );
    expect(pages.toSorted()).toEqual(built.toSorted());
  });

  it('links each editor to a node the catalogue knows', () => {
    const paths = new Set(NAV_NODES.map((node) => node.path));
    for (const path of Object.values(RULE_EDITORS)) expect(paths.has(path), path).toBe(true);
  });
});
