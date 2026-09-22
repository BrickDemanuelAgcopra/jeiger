/**
 * P18's fourth acceptance criterion, at the service level: **the completion
 * percentage** (`PROF-4`, feature map §2 "Completion rules engine").
 *
 * The arithmetic is asserted in `packages/contracts/test/profile-completion.test.ts`,
 * where the pure function lives. What is asserted here is the part the service
 * decides — *which* elements exist:
 *
 * - the five things a `PROF-1` profile is: a name, a bio, a home location, a
 *   language and a photo;
 * - every catalogue field the caller's country **offers them**, so a field a
 *   jurisdiction hides never counts against somebody who is not allowed to
 *   answer it;
 * - and the photo, which comes from `MEDIA_LOOKUP` because this module may not
 *   read `media` — including what happens when that port is unavailable.
 *
 * Plus the two properties `ProfileService` owns: the percentage is **stored**
 * so a card need not re-derive it, and it is recomputed on every write that
 * could move it.
 */

import { describe, expect, it, vi } from 'vitest';
import { PROFILE_FIELDS } from '@jeiger/contracts';

import { BadgeService } from '../../../src/modules/profile/badges/badge.service.js';
import {
  CATALOGUE_ELEMENT_PREFIX,
  COMPLETION_ELEMENTS,
  ProfileCompletionService,
} from '../../../src/modules/profile/completion/profile-completion.service.js';
import { ProfilePrivacyService } from '../../../src/modules/profile/privacy/profile-privacy.service.js';
import { ViewerRelationRegistry } from '../../../src/modules/profile/privacy/viewer-relation.registry.js';
import { ProfileEvents } from '../../../src/modules/profile/profile.events.js';
import { ProfileService } from '../../../src/modules/profile/profile.service.js';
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
  fieldFrom,
} from './support/fakes.js';

const CATALOGUE_COUNT = PROFILE_FIELDS.length;

async function completionFor(
  options: {
    profile?: Record<string, unknown>;
    values?: { fieldId: string }[];
    country?: string;
    weights?: Record<string, number>;
    images?: number;
  } = {},
) {
  const store = new FakeProfileStore();
  await store.ensure(USER);
  if (options.profile !== undefined) await store.upsert(USER, options.profile);

  const fields = new FakeFieldService();
  const service = new ProfileCompletionService(
    fakeConfig(
      options.weights === undefined ? {} : { 'profile.completion_weights': options.weights },
    ),
    fakeMedia({ images: options.images ?? 0 }),
  );

  return service.compute({
    profile: (await store.find(USER)) as never,
    values: (options.values ?? []) as never,
    fields: await fields.forCountry(options.country),
    country: options.country,
  });
}

describe('what counts', () => {
  it('is the five unified elements plus every field this country offers', async () => {
    const completion = await completionFor({ country: 'DE' });

    expect(completion.elements).toHaveLength(5 + CATALOGUE_COUNT);
    expect(completion.elements.map((element) => element.key)).toEqual(
      expect.arrayContaining([
        COMPLETION_ELEMENTS.displayName,
        COMPLETION_ELEMENTS.bio,
        COMPLETION_ELEMENTS.homeLocation,
        COMPLETION_ELEMENTS.language,
        COMPLETION_ELEMENTS.photo,
        `${CATALOGUE_ELEMENT_PREFIX}birthdate`,
      ]),
    );
  });

  it('is zero for a profile nobody has written', async () => {
    expect((await completionFor()).pct).toBe(0);
  });

  it('counts a filled column and ignores a whitespace-only one', async () => {
    const blank = await completionFor({ profile: { displayName: '   ', bio: '  ' } });
    expect(blank.pct).toBe(0);

    const filled = await completionFor({ profile: { displayName: 'Ada', bio: 'Engineer.' } });
    expect(filled.elements.find((e) => e.key === 'display_name')?.complete).toBe(true);
    expect(filled.pct).toBeGreaterThan(0);
  });

  it('counts a home location and a language', async () => {
    const completion = await completionFor({
      profile: { homeLocationId: LOCATION, language: 'en' },
    });

    expect(completion.elements.find((e) => e.key === 'home_location')?.complete).toBe(true);
    expect(completion.elements.find((e) => e.key === 'language')?.complete).toBe(true);
  });

  it('counts an answered catalogue field by its id, not by its key', async () => {
    const completion = await completionFor({ values: [{ fieldId: 'field-birthdate' }] });

    expect(
      completion.elements.find((e) => e.key === `${CATALOGUE_ELEMENT_PREFIX}birthdate`)?.complete,
    ).toBe(true);
  });
});

describe('the photo element', () => {
  it('is complete when the media module reports one', async () => {
    const completion = await completionFor({ images: 1 });
    expect(completion.elements.find((e) => e.key === 'photo')?.complete).toBe(true);
  });

  it('counts as "no photo" — never as a failure — when the media port is down', async () => {
    // An under-reported percentage during a media outage is recoverable; a 500
    // on every profile page is not.
    const service = new ProfileCompletionService(fakeConfig(), {
      countFor: vi.fn(async () => {
        throw new Error('media is down');
      }),
      profileMediaIds: vi.fn(async () => []),
    } as never);

    const store = new FakeProfileStore();
    await store.ensure(USER);

    const completion = await service.compute({
      profile: (await store.find(USER)) as never,
      values: [],
      fields: [],
      country: undefined,
    });

    expect(completion.elements.find((e) => e.key === 'photo')?.complete).toBe(false);
  });
});

describe('the region', () => {
  it('does not count a field this country hides against the caller', async () => {
    // The important half of "elements are derived, not listed": somebody who is
    // not allowed to answer a field must not be marked incomplete for it.
    const fields = new FakeFieldService([
      {
        ...fieldFrom(PROFILE_FIELDS[1]!),
        regionRules: { hiddenIn: ['FR'], visibleOnlyIn: [], requiredIn: [] },
      },
    ]);

    const service = new ProfileCompletionService(fakeConfig(), fakeMedia());
    const store = new FakeProfileStore();
    await store.ensure(USER);

    const inFrance = await service.compute({
      profile: (await store.find(USER)) as never,
      values: [],
      fields: await fields.forCountry('FR'),
      country: 'FR',
    });
    const inGermany = await service.compute({
      profile: (await store.find(USER)) as never,
      values: [],
      fields: await fields.forCountry('DE'),
      country: 'DE',
    });

    // Five unified elements in France, six in Germany.
    expect(inFrance.elements).toHaveLength(5);
    expect(inGermany.elements).toHaveLength(6);
  });
});

describe('the configured weights', () => {
  it('makes a weighted element worth more, and a zero-weighted one worth nothing', async () => {
    const weights = Object.fromEntries(
      PROFILE_FIELDS.map((seed) => [`${CATALOGUE_ELEMENT_PREFIX}${seed.key}`, 0]),
    );

    // Every catalogue field weighted out leaves the five unified elements.
    const only = await completionFor({
      weights: { ...weights, bio: 0, home_location: 0, language: 0, photo: 0 },
      profile: { displayName: 'Ada' },
    });

    expect(only.elements.map((element) => element.key)).toEqual(['display_name']);
    expect(only.pct).toBe(100);
  });

  it('uses the catalogue default — uniform — when nothing is configured', async () => {
    // `profile.completion_weights` ships `{}`, and an element with no entry
    // weighs one: the absence of a weighting rather than a guessed one.
    const completion = await completionFor({ profile: { displayName: 'Ada' } });
    expect(completion.elements.every((element) => element.weight === 1)).toBe(true);
  });
});

describe('missingRequired', () => {
  it('names the required, unanswered fields and nothing else', async () => {
    const completion = await completionFor({ country: 'DE' });
    // `birthdate` is the one field the catalogue requires everywhere: age
    // gating is enforced server-side and `can()` step 2 reads the age it
    // establishes.
    expect(completion.missingRequired).toEqual(['birthdate']);
  });

  it('drops a field once it is answered', async () => {
    const completion = await completionFor({
      country: 'DE',
      values: [{ fieldId: 'field-birthdate' }],
    });
    expect(completion.missingRequired).toEqual([]);
  });
});

/** The whole service, wired over the in-memory store. */
async function profileService() {
  const store = new FakeProfileStore();
  const events = new FakeEventBus();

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
    new ProfileStatRegistry(),
    fakeLocations(),
    fakeConfig(),
    new ProfileEvents(events as never),
    // P85b: no policy scan in this suite — the detectors are their own file.
    undefined,
  );

  return { store, profiles, events };
}

describe('ProfileService stores it', () => {
  it('writes `completion_pct` so a card need not re-derive it', async () => {
    const { store, profiles } = await profileService();

    await profiles.update({ userId: USER }, { displayName: 'Ada', bio: 'Engineer.' });

    const stored = await store.find(USER);
    const read = await profiles.read({ userId: USER });
    expect(stored?.['completionPct']).toBe(read.completion.pct);
    expect(read.completion.pct).toBeGreaterThan(0);
  });

  it('recomputes on every edit that could move it', async () => {
    const { store, profiles } = await profileService();

    await profiles.update({ userId: USER }, { displayName: 'Ada' });
    const first = (await store.find(USER))?.['completionPct'] as number;

    await profiles.update({ userId: USER }, { bio: 'Engineer.' });
    const second = (await store.find(USER))?.['completionPct'] as number;

    expect(second).toBeGreaterThan(first);
  });
});
