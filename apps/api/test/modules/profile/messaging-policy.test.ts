/**
 * `MESSAGING_POLICY` — `PROF-5`'s `dmControl`, decided (P24).
 *
 * The whole matrix, row by row, because it is the one place four settings are
 * resolved against three different facts and getting a row wrong is a message
 * either delivered to somebody who forbade it or refused to somebody who did
 * not.
 *
 * Two of the assertions are about failure rather than about the matrix, and
 * they are the ones worth reading:
 *
 *  - **An absent profile row resolves to the shipped default**, not to a
 *    refusal. `ProfileStore.ensure` writes the row lazily, so a brand-new
 *    account has none — and reading that as "expressed no preference, deny"
 *    made every fresh account unmessageable. Found by sending a first message
 *    by hand against a running API.
 *  - **A store that throws refuses.** That *is* fail-closed, and the
 *    distinction from the case above is the point: an error cannot say what the
 *    setting is, while an absence can.
 */

import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_PROFILE_PRIVACY } from '@jeiger/contracts';

import { MessagingPolicyService } from '../../../src/modules/profile/privacy/messaging-policy.service.js';
import { ProfilePrivacyService } from '../../../src/modules/profile/privacy/profile-privacy.service.js';
import { ViewerRelationRegistry } from '../../../src/modules/profile/privacy/viewer-relation.registry.js';

const OWNER = 'aaaaaaaa-1111-4111-8111-111111111111';
const SENDER = 'bbbbbbbb-1111-4111-8111-111111111111';

function build(options: {
  privacy?: Record<string, unknown> | null;
  missing?: boolean;
  throws?: boolean;
  isMatch?: boolean;
}) {
  const store = {
    find: vi.fn(async () => {
      if (options.throws === true) throw new Error('profiles is unavailable');
      if (options.missing === true) return null;
      return { privacy: options.privacy ?? DEFAULT_PROFILE_PRIVACY };
    }),
  };

  const registry = new ViewerRelationRegistry();
  registry.register({ name: 'dating', isMatch: async () => options.isMatch === true });

  return new MessagingPolicyService(store as never, new ProfilePrivacyService(registry), registry);
}

describe('the dmControl matrix', () => {
  it('lets anybody through on `anyone`', async () => {
    const policy = build({ privacy: { dmControl: 'anyone' } });
    expect(await policy.canReceiveDirectMessage(OWNER, SENDER, { isFriend: false })).toBe(true);
  });

  it('refuses everybody on `none`, friend or not', async () => {
    const policy = build({ privacy: { dmControl: 'none' } });
    expect(await policy.canReceiveDirectMessage(OWNER, SENDER, { isFriend: true })).toBe(false);
  });

  it('takes the friendship from the caller on `friends`', async () => {
    // The one fact `modules/social` owns, and the reason the decision is split
    // across two modules at all.
    const policy = build({ privacy: { dmControl: 'friends' } });
    expect(await policy.canReceiveDirectMessage(OWNER, SENDER, { isFriend: true })).toBe(true);
    expect(await policy.canReceiveDirectMessage(OWNER, SENDER, { isFriend: false })).toBe(false);
  });

  it('asks its own registry on `matches`, and ignores the friendship', async () => {
    const matched = build({ privacy: { dmControl: 'matches' }, isMatch: true });
    const unmatched = build({ privacy: { dmControl: 'matches' }, isMatch: false });

    expect(await matched.canReceiveDirectMessage(OWNER, SENDER, { isFriend: false })).toBe(true);
    expect(await unmatched.canReceiveDirectMessage(OWNER, SENDER, { isFriend: true })).toBe(false);
  });

  it('always lets an account message itself', async () => {
    const policy = build({ privacy: { dmControl: 'none' } });
    expect(await policy.canReceiveDirectMessage(OWNER, OWNER, { isFriend: false })).toBe(true);
  });
});

describe('what an absent row and an unreachable store mean', () => {
  it('applies the shipped default when the profile row does not exist yet', async () => {
    // `DEFAULT_PROFILE_PRIVACY.dmControl` is `anyone`, and the contracts file
    // says why: shipping `none` would make no first message possible until
    // every user changed a setting.
    expect(DEFAULT_PROFILE_PRIVACY.dmControl).toBe('anyone');

    const policy = build({ missing: true });
    expect(await policy.canReceiveDirectMessage(OWNER, SENDER, { isFriend: false })).toBe(true);
  });

  it('refuses when the store throws', async () => {
    const policy = build({ throws: true });
    expect(await policy.canReceiveDirectMessage(OWNER, SENDER, { isFriend: true })).toBe(false);
  });

  it('fills a setting a stored row predates', async () => {
    // A row written before `dmControl` existed has no key for it; the merge is
    // what stops that being a refusal.
    const policy = build({ privacy: { hideGroups: true } });
    expect(await policy.canReceiveDirectMessage(OWNER, SENDER, { isFriend: false })).toBe(true);
  });
});
