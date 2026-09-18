/**
 * `DateEventMatchRegistry` — PDD §21 `date_event.require_match` as a hook
 * P67's dating module fills (P61 · TASK-061, ADR-069).
 *
 * Every row of the decision, and the one property the rule exists for: an
 * answer nobody can give is a refusal.
 */

import { describe, expect, it, vi } from 'vitest';

import { DateEventMatchRegistry } from '../../../src/modules/event/participants/date-event-match.registry.js';

const ORGANIZER = 'aaaaaaaa-0000-4000-8000-000000000001';
const INVITEE = 'aaaaaaaa-0000-4000-8000-000000000002';

function registry(requireMatch: boolean) {
  const config = { get: vi.fn(async () => requireMatch) };
  return { matches: new DateEventMatchRegistry(config as never), config };
}

describe('DateEventMatchRegistry.decide', () => {
  it('allows anybody, and asks no check, when the rule is off', async () => {
    const { matches, config } = registry(false);
    const isMatch = vi.fn(async () => false);
    matches.register({ name: 'dating', isMatch });

    await expect(
      matches.decide({ organizerUserId: ORGANIZER, inviteeUserId: null }),
    ).resolves.toEqual({ allowed: true });
    expect(isMatch).not.toHaveBeenCalled();
    expect(config.get).toHaveBeenCalledWith('date_event.require_match', {});
  });

  it('refuses an invitee with no account, and an organizer whose account is gone', async () => {
    const { matches } = registry(true);
    matches.register({ name: 'dating', isMatch: async () => true });

    await expect(
      matches.decide({ organizerUserId: ORGANIZER, inviteeUserId: null }),
    ).resolves.toEqual({ allowed: false, reason: 'not_an_account' });
    await expect(
      matches.decide({ organizerUserId: null, inviteeUserId: INVITEE }),
    ).resolves.toEqual({
      allowed: false,
      reason: 'not_an_account',
    });
  });

  it('fails closed when nothing can check a match', async () => {
    const { matches } = registry(true);
    await expect(
      matches.decide({ organizerUserId: ORGANIZER, inviteeUserId: INVITEE }),
    ).resolves.toEqual({ allowed: false, reason: 'no_match_check' });
  });

  it('allows a match only when every registered check agrees', async () => {
    const { matches } = registry(true);
    const first = vi.fn(async () => true);
    matches.register({ name: 'dating', isMatch: first });
    await expect(
      matches.decide({ organizerUserId: ORGANIZER, inviteeUserId: INVITEE }),
    ).resolves.toEqual({ allowed: true });
    expect(first).toHaveBeenCalledWith(ORGANIZER, INVITEE);

    matches.register({ name: 'blocks', isMatch: async () => false });
    await expect(
      matches.decide({ organizerUserId: ORGANIZER, inviteeUserId: INVITEE }),
    ).resolves.toEqual({ allowed: false, reason: 'not_a_match' });
  });

  it('treats a check that throws as a no', async () => {
    const { matches } = registry(true);
    matches.register({
      name: 'dating',
      isMatch: async () => {
        throw new Error('opensearch down');
      },
    });
    await expect(
      matches.decide({ organizerUserId: ORGANIZER, inviteeUserId: INVITEE }),
    ).resolves.toEqual({ allowed: false, reason: 'not_a_match' });
  });

  it('refuses a second check under the same name', () => {
    const { matches } = registry(true);
    matches.register({ name: 'dating', isMatch: async () => true });
    expect(() => matches.register({ name: 'dating', isMatch: async () => true })).toThrow(
      /already registered/,
    );
  });
});

describe('DateEventMatchRegistry.counterpartOf (P69 Suggest a Date)', () => {
  const MATCH = 'bbbbbbbb-0000-4000-8000-000000000001';

  it('is nobody when no check can name one', async () => {
    const { matches } = registry(true);
    await expect(matches.counterpartOf(ORGANIZER, MATCH)).resolves.toBeNull();
    // A check without the optional hook does not answer either.
    matches.register({ name: 'dating', isMatch: async () => true });
    await expect(matches.counterpartOf(ORGANIZER, MATCH)).resolves.toBeNull();
  });

  it('names the counterpart every answering check agrees on, whatever require_match says', async () => {
    const { matches } = registry(false);
    matches.register({
      name: 'dating',
      isMatch: async () => true,
      activeCounterpartOf: async () => INVITEE,
    });
    await expect(matches.counterpartOf(ORGANIZER, MATCH)).resolves.toBe(INVITEE);
  });

  it('fails closed on a throw or a disagreement', async () => {
    const { matches } = registry(true);
    matches.register({
      name: 'a',
      isMatch: async () => true,
      activeCounterpartOf: async () => INVITEE,
    });
    matches.register({
      name: 'b',
      isMatch: async () => true,
      activeCounterpartOf: async () => ORGANIZER,
    });
    await expect(matches.counterpartOf(ORGANIZER, MATCH)).resolves.toBeNull();

    const other = registry(true).matches;
    other.register({
      name: 'a',
      isMatch: async () => true,
      activeCounterpartOf: async () => {
        throw new Error('db down');
      },
    });
    await expect(other.counterpartOf(ORGANIZER, MATCH)).resolves.toBeNull();
  });
});
