/**
 * `ProfileService` — the naming rules, the home location, and the event
 * (`PROF-1`, `PROF-5`, PDD §11).
 *
 * Three properties, each a decision rather than a consequence:
 *
 * 1. **The naming and bio rules are configuration.** The service applies
 *    `profile.display_name_*` and `profile.bio_max_length`, so an administrator
 *    tightening either changes what the API accepts with no deploy — and the
 *    refusal is a *field* error a form can attach to a control.
 * 2. **A home location has to exist.** Asked of `LocationService`, the
 *    interface `GeoModule` exports, so an unknown id is a 422 rather than a
 *    constraint violation the error filter turns into a 500.
 * 3. **`profile.updated` carries no profile content.** A domain event is read
 *    by consumers with no business seeing personal data.
 */

import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DEFAULT_PROFILE_PRIVACY } from '@jeiger/contracts';

import { ProfilePrivacyDto } from '../../../src/modules/profile/dto/profile.dto.js';

import { BadgeService } from '../../../src/modules/profile/badges/badge.service.js';
import { ProfileCompletionService } from '../../../src/modules/profile/completion/profile-completion.service.js';
import { ProfilePrivacyService } from '../../../src/modules/profile/privacy/profile-privacy.service.js';
import { ViewerRelationRegistry } from '../../../src/modules/profile/privacy/viewer-relation.registry.js';
import { ProfileEvents } from '../../../src/modules/profile/profile.events.js';
import {
  ProfileFieldRuleError,
  ProfileService,
} from '../../../src/modules/profile/profile.service.js';
import { ProfileStatRegistry } from '../../../src/modules/profile/stats/profile-stat.registry.js';
import {
  FakeAudit,
  FakeEventBus,
  FakeFieldService,
  FakeProfileStore,
  LOCATION,
  USER,
  fakeConfig,
  fakeDataSource,
  fakeLocations,
  fakeMedia,
} from './support/fakes.js';

function build(config: Record<string, unknown> = {}) {
  const store = new FakeProfileStore();
  const bus = new FakeEventBus();
  const stats = new ProfileStatRegistry();

  const profiles = new ProfileService(
    store as never,
    new FakeFieldService() as never,
    new ProfileCompletionService(fakeConfig(), fakeMedia()),
    new ProfilePrivacyService(new ViewerRelationRegistry()),
    new BadgeService(
      fakeDataSource(),
      store as never,
      new FakeAudit() as never,
      new ProfileEvents(new FakeEventBus() as never),
    ),
    stats,
    fakeLocations(),
    fakeConfig(config as never),
    new ProfileEvents(bus as never),
    // P85b: no policy scan in this suite — the detectors are their own file.
    undefined,
  );

  return { store, profiles, bus, stats };
}

const actor = { userId: USER };

describe('reading a profile nobody has written', () => {
  it('answers with nulls rather than a 404', async () => {
    // The row is created lazily, so "empty" and "missing" are the same state
    // and a settings screen must not have to tell them apart.
    const { profiles } = build();
    const own = await profiles.read(actor);

    expect(own).toMatchObject({ userId: USER, displayName: null, bio: null, fields: [] });
    expect(own.privacy).toEqual({
      hideGroups: false,
      hideInterests: false,
      dmControl: 'anyone',
      hideStats: false,
      hideFromLeaderboard: false,
      // P87d · `PROF-6`: an `allow` among the `hide`s, shipped on. What keeps
      // the feature closed on a fresh install is its flag, not this.
      allowProfileSharing: true,
    });
  });
});

describe('the naming rules', () => {
  it('accepts a name the configured pattern admits', async () => {
    const { profiles } = build();
    const updated = await profiles.update(actor, { displayName: "  Anne-Marie O'Neill  " });

    // Trimmed on the way in, so the stored value is what is rendered.
    expect(updated.displayName).toBe("Anne-Marie O'Neill");
  });

  it('refuses one that is too short, with a field error a form can bind', async () => {
    const { profiles } = build();

    // The service raises a named issue and the controller turns it into a 422
    // with `fieldErrors` — see `me-profile.controller.ts`. Splitting it that way
    // is what lets the same rule serve the HTTP boundary and a future SDK.
    await expect(profiles.update(actor, { displayName: 'A' })).rejects.toMatchObject({
      name: 'ProfileFieldRuleError',
      path: 'displayName',
      issue: 'too_short',
    });
  });

  it('applies the configured length rather than a constant', async () => {
    const { profiles } = build({ 'profile.display_name_max_length': 5 });

    await expect(profiles.update(actor, { displayName: 'Ada' })).resolves.toBeDefined();
    await expect(profiles.update(actor, { displayName: 'Ada Lovelace' })).rejects.toMatchObject({
      issue: 'too_long',
    });
  });

  it('refuses characters the pattern does not admit', async () => {
    const { profiles } = build();

    await expect(profiles.update(actor, { displayName: 'Ada <b>' })).rejects.toMatchObject({
      issue: 'invalid_characters',
    });
  });

  it('clears the name on `null` without applying the rules to nothing', async () => {
    const { profiles } = build();
    await profiles.update(actor, { displayName: 'Ada' });

    expect((await profiles.update(actor, { displayName: null })).displayName).toBeNull();
  });
});

describe('the bio rule', () => {
  it('applies `profile.bio_max_length`', async () => {
    const { profiles } = build({ 'profile.bio_max_length': 10 });

    await expect(profiles.update(actor, { bio: 'Short.' })).resolves.toBeDefined();
    await expect(profiles.update(actor, { bio: 'x'.repeat(11) })).rejects.toBeInstanceOf(
      ProfileFieldRuleError,
    );
  });
});

describe('the home location', () => {
  it('accepts an id `locations` knows', async () => {
    const { profiles } = build();
    expect((await profiles.update(actor, { homeLocationId: LOCATION })).homeLocationId).toBe(
      LOCATION,
    );
  });

  it('refuses one it does not, as a field error rather than a constraint violation', async () => {
    const { profiles } = build();

    await expect(
      profiles.update(actor, { homeLocationId: '99999999-2222-4333-8444-555555555555' }),
    ).rejects.toMatchObject({ path: 'homeLocationId', issue: 'unknown_location' });
  });
});

describe('the privacy block', () => {
  it('merges a partial change rather than replacing the block', async () => {
    const { profiles } = build();

    await profiles.update(actor, { privacy: { hideStats: true } });
    const own = await profiles.update(actor, { privacy: { dmControl: 'matches' } });

    // Both changes survive: a client sending one switch must not silently reset
    // the other five to the platform defaults.
    expect(own.privacy).toEqual({
      hideGroups: false,
      hideInterests: false,
      dmControl: 'matches',
      hideStats: true,
      hideFromLeaderboard: false,
      allowProfileSharing: true,
    });
  });
});

describe('`profile.updated`', () => {
  it('is published on an edit, with no profile content on it', async () => {
    const { profiles, bus } = build();
    await profiles.update(actor, { displayName: 'Ada', bio: 'Engineer.' });

    expect(bus.published).toHaveLength(1);
    expect(bus.published[0]?.name).toBe('profile.updated');
    expect(bus.published[0]?.payload).toEqual({ userId: USER, change: 'profile' });

    // Not the bio, not the name — a Redis stream is not a place to put a
    // dating profile, and a consumer that needs the content reads the profile.
    expect(JSON.stringify(bus.published)).not.toContain('Engineer');
    expect(JSON.stringify(bus.published)).not.toContain('Ada');
  });

  it('does not fail the write when the bus is unavailable', async () => {
    const store = new FakeProfileStore();
    const events = new ProfileEvents({
      publish: async () => {
        throw new Error('redis streams are down');
      },
    } as never);

    const profiles = new ProfileService(
      store as never,
      new FakeFieldService() as never,
      new ProfileCompletionService(fakeConfig(), fakeMedia()),
      new ProfilePrivacyService(new ViewerRelationRegistry()),
      new BadgeService(fakeDataSource(), store as never, new FakeAudit() as never, events),
      new ProfileStatRegistry(),
      fakeLocations(),
      fakeConfig(),
      events,
      // P85b: no policy scan in this suite — the detectors are their own file.
      undefined,
    );

    // The write is committed by the time the event runs, so the API's answer is
    // already correct; a lost event costs a stale index entry.
    await expect(profiles.update(actor, { displayName: 'Ada' })).resolves.toMatchObject({
      displayName: 'Ada',
    });
  });
});

describe('the statistics', () => {
  it('serves only the keys `profile.visible_stats` names, in that order', async () => {
    const { profiles, stats } = build({
      'profile.visible_stats': ['review_count', 'member_since'],
    });
    stats.register({ key: 'member_since', valueFor: async () => '2024-03-01' });
    stats.register({ key: 'review_count', valueFor: async () => '12' });
    stats.register({ key: 'secret_count', valueFor: async () => '99' });

    expect((await profiles.read(actor)).stats).toEqual([
      { key: 'review_count', value: '12' },
      { key: 'member_since', value: '2024-03-01' },
    ]);
  });

  it('omits a configured statistic nobody contributed', async () => {
    // "0 reviews" and "reviews do not exist in this deployment" are different
    // statements, and only one of them is true today.
    const { profiles } = build();
    expect((await profiles.read(actor)).stats).toEqual([]);
  });
});

/**
 * The two halves of the privacy block must agree (P87d).
 *
 * `ProfilePrivacySchema` is what the service stores and `ProfilePrivacyDto` is
 * what the global `ValidationPipe` admits — and `forbidNonWhitelisted` means a
 * setting present in the first and missing from the second is a setting
 * **nobody can ever write**. The write answers 400, the value stays at its
 * default, and every read and every rule test keeps passing, because the rule
 * itself is right.
 *
 * That is exactly what shipped for `allowProfileSharing` until the feature was
 * walked against a live `api-core`: `PATCH /me/profile` refused the one field
 * the whole of `PROF-6`'s sharing flag consists of. No unit test, no typecheck
 * and no contract digest models "what does the pipe do with this key", so this
 * runs the pipe's own options over the real DTO.
 *
 * The first attempt at this sweep compared `Object.keys(plainToInstance(...))`
 * and passed with the property removed, because `plainToInstance` copies
 * unknown keys — `forbidNonWhitelisted` is what refuses them, and only
 * `validate` applies it. Mutation-checking the test is what caught that.
 */
describe('the privacy DTO and the privacy schema', () => {
  /** The pipe's own options, from `main.ts`. */
  const PIPE = { whitelist: true, forbidNonWhitelisted: true } as const;

  it('admits every setting the schema defines', async () => {
    const body = Object.fromEntries(
      Object.entries(DEFAULT_PROFILE_PRIVACY).map(([key, value]) => [key, value]),
    );
    const errors = await validate(plainToInstance(ProfilePrivacyDto, body), PIPE);
    expect(errors).toEqual([]);
  });

  it('admits each setting on its own, so one missing decorator names itself', async () => {
    // Separately rather than together, because the failure message is the
    // point: "allowProfileSharing is in the schema and not in the DTO" is a
    // sentence somebody can act on, and one aggregate error is not.
    const refused = (
      await Promise.all(
        Object.entries(DEFAULT_PROFILE_PRIVACY).map(async ([key, value]) => {
          const errors = await validate(plainToInstance(ProfilePrivacyDto, { [key]: value }), PIPE);
          return errors.length === 0 ? null : key;
        }),
      )
    ).filter((key) => key !== null);

    expect(refused, 'these are in ProfilePrivacySchema and not in ProfilePrivacyDto').toEqual([]);
  });

  it('still refuses a key neither half has', async () => {
    const errors = await validate(plainToInstance(ProfilePrivacyDto, { notASetting: true }), PIPE);
    expect(errors).not.toEqual([]);
  });
});
