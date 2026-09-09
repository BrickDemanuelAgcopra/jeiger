/**
 * The three registries this module ships or claims, and the failure posture
 * each of them is *for*.
 *
 * They are the same pattern four times over in this codebase
 * (`ModeEligibilityRegistry`, `GeoEligibilityRegistry`, `DataRightsRegistry`,
 * `MediaOwnerRegistry`), and in every case the default — what happens when
 * nobody has registered, or a contributor throws — is the security property.
 * That is what is asserted here.
 *
 * `ProfileMediaOwnerContributor` is included because P17 wrote its tests inside
 * `modules/content` and P18 took the contributor back: `modules/content` could
 * answer "the owner is the uploader" and could not answer "who else may see
 * it", which is `PROF-5`.
 */

import { describe, expect, it } from 'vitest';

import { MediaOwnerRegistry } from '../../../src/modules/content/media/owners/media-owner.registry.js';
import { ProfileMediaOwnerContributor } from '../../../src/modules/profile/media/profile-media-owner.contributor.js';
import { ProfilePrivacyService } from '../../../src/modules/profile/privacy/profile-privacy.service.js';
import { ViewerRelationRegistry } from '../../../src/modules/profile/privacy/viewer-relation.registry.js';
import { ProfileStatRegistry } from '../../../src/modules/profile/stats/profile-stat.registry.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { OTHER, USER } from './support/fakes.js';

const principal = (id: string): Principal => ({ id }) as unknown as Principal;

describe('ProfileStatRegistry', () => {
  it('serves the configured keys in order and skips one nobody claimed', async () => {
    const registry = new ProfileStatRegistry();
    registry.register({ key: 'member_since', valueFor: async () => '2024-03-01' });

    expect(await registry.statsFor(USER, ['review_count', 'member_since'])).toEqual([
      { key: 'member_since', value: '2024-03-01' },
    ]);
  });

  it('omits a statistic whose contributor answered `null`', async () => {
    const registry = new ProfileStatRegistry();
    registry.register({ key: 'review_count', valueFor: async () => null });

    expect(await registry.statsFor(USER, ['review_count'])).toEqual([]);
  });

  it('omits a statistic whose contributor threw, and serves the rest', async () => {
    // One module's outage must not make every profile look broken.
    const registry = new ProfileStatRegistry();
    registry.register({ key: 'member_since', valueFor: async () => '2024-03-01' });
    registry.register({
      key: 'review_count',
      valueFor: async () => {
        throw new Error('reviews are down');
      },
    });

    expect(await registry.statsFor(USER, ['member_since', 'review_count'])).toEqual([
      { key: 'member_since', value: '2024-03-01' },
    ]);
  });

  it('refuses two modules claiming one number', () => {
    // Which one won would otherwise depend on module initialisation order.
    const registry = new ProfileStatRegistry();
    registry.register({ key: 'review_count', valueFor: async () => '1' });

    expect(() => registry.register({ key: 'review_count', valueFor: async () => '2' })).toThrow(
      /already claimed/u,
    );
  });
});

describe('ViewerRelationRegistry', () => {
  it('says nobody is a match until something registers', async () => {
    // The documented state until P65: the failure direction that shows less.
    const registry = new ViewerRelationRegistry();
    expect(registry.claimed()).toEqual([]);
    expect(await registry.isMatch(USER, OTHER)).toBe(false);
  });

  it('says nobody is blocked until something registers', async () => {
    const registry = new ViewerRelationRegistry();
    expect(await registry.isBlocked(USER, OTHER)).toBe(false);
  });

  it('lets a contributor answer one question and not the other', async () => {
    // P65 owns `matches` and P24 owns `blocks`; neither should have to
    // implement the other's question in order to register.
    const registry = new ViewerRelationRegistry();
    registry.register({ name: 'dating', isMatch: async () => true });

    expect(await registry.isMatch(USER, OTHER)).toBe(true);
    expect(await registry.isBlocked(USER, OTHER)).toBe(false);
  });

  it('treats a failed match check as "not a match"', async () => {
    const registry = new ViewerRelationRegistry();
    registry.register({
      name: 'dating',
      isMatch: async () => {
        throw new Error('down');
      },
    });

    expect(await registry.isMatch(USER, OTHER)).toBe(false);
  });

  it('treats a failed block check as "blocked"', async () => {
    // The opposite direction, deliberately: serving a profile to somebody who
    // blocked its owner is the outcome that cannot be taken back.
    const registry = new ViewerRelationRegistry();
    registry.register({
      name: 'social',
      isBlocked: async () => {
        throw new Error('down');
      },
    });

    expect(await registry.isBlocked(USER, OTHER)).toBe(true);
  });
});

/** The contributor over an empty registry and an empty relation seam. */
const build = () => {
  const registry = new MediaOwnerRegistry();
  const relations = new ViewerRelationRegistry();
  const contributor = new ProfileMediaOwnerContributor(
    registry,
    new ProfilePrivacyService(relations),
  );
  return { registry, relations, contributor };
};

describe('ProfileMediaOwnerContributor', () => {
  it('claims `profile` and nothing else', () => {
    const { registry, contributor } = build();
    contributor.onModuleInit();

    expect(registry.claimed()).toEqual(['profile']);
  });

  it('is self-ownership for management, which needs no table', async () => {
    const { contributor } = build();

    expect(await contributor.canManage(principal(USER), USER)).toBe(true);
    // Not an administrator either: the moderation console acts through
    // `/admin/media`, which is audited, and a support agent reordering somebody's
    // photos through the ordinary route would leave no record.
    expect(await contributor.canManage(principal(OTHER), USER)).toBe(false);
  });

  it('asks profile privacy for visibility, which P17 could not', async () => {
    const { contributor } = build();

    expect(await contributor.isVisible(principal(USER), USER)).toBe(true);
    // The change P18 makes: another signed-in account can now see a profile's
    // photos, because it can see the profile.
    expect(await contributor.isVisible(principal(OTHER), USER)).toBe(true);
    // And a logged-out visitor still cannot — PRD §12 questions 46 and 51.
    expect(await contributor.isVisible(null, USER)).toBe(false);
  });

  it('hides a gallery from a viewer a block contributor names', async () => {
    const { relations, contributor } = build();
    relations.register({ name: 'social', isBlocked: async () => true });

    expect(await contributor.isVisible(principal(OTHER), USER)).toBe(false);
    expect(await contributor.isVisible(principal(USER), USER)).toBe(true);
  });
});
