/**
 * P18's third acceptance criterion: **a hidden field is absent from the
 * preview** (`PROF-5`, feature map §2).
 *
 * "Absent" is the assertion that matters and it is stronger than "not shown":
 * the preview drops the answer rather than returning it flagged, because
 * "this profile has an ethnicity you cannot see" is itself the disclosure the
 * setting exists to prevent. Every test below checks the key is *not in the
 * response*, not that a boolean beside it is false.
 *
 * The five rules that decide what a viewer sees, one block each:
 *
 * 1. the owner sees everything, including `hidden`;
 * 2. `public` reaches everybody, `matches` reaches a match, `hidden` reaches
 *    nobody;
 * 3. `hideInterests` removes a whole section, by the catalogue's `section`
 *    rather than by a list of keys written here;
 * 4. `hideStats` removes the activity statistics;
 * 5. the preview is the public route — "as others see it" cannot disagree with
 *    what others actually get, because it is the same call.
 */

import { describe, expect, it } from 'vitest';
import { profileFieldSeed } from '@jeiger/contracts';

import { BadgeService } from '../../../src/modules/profile/badges/badge.service.js';
import { ProfileCompletionService } from '../../../src/modules/profile/completion/profile-completion.service.js';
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
  OTHER,
  USER,
  fakeConfig,
  fakeDataSource,
  fakeLocations,
  fakeMedia,
} from './support/fakes.js';

/** Everything wired, with a `matches` answer, a `hidden` one and a public one. */
async function harness(options: { matched?: boolean } = {}) {
  const store = new FakeProfileStore();
  const fields = new FakeFieldService();
  const relations = new ViewerRelationRegistry();
  const stats = new ProfileStatRegistry();

  if (options.matched === true) {
    relations.register({ name: 'test-dating', isMatch: async () => true });
  }

  stats.register({ key: 'member_since', valueFor: async () => '2024-03-01' });

  const privacy = new ProfilePrivacyService(relations);
  const badges = new BadgeService(
    fakeDataSource(),
    store as never,
    new FakeAudit() as never,
    new ProfileEvents(new FakeEventBus() as never),
  );

  const profiles = new ProfileService(
    store as never,
    fields as never,
    new ProfileCompletionService(fakeConfig(), fakeMedia()),
    privacy,
    badges,
    stats,
    fakeLocations(),
    fakeConfig(),
    new ProfileEvents(new FakeEventBus() as never),
    // P85b: no policy scan in this suite — the detectors are their own file.
    undefined,
  );

  await store.ensure(USER);
  await store.putValue({
    userId: USER,
    fieldId: 'field-occupation',
    value: 'Structural engineer',
    visibility: 'public',
  });
  await store.putValue({
    userId: USER,
    fieldId: 'field-intentions',
    value: ['long_term'],
    visibility: 'matches',
  });
  await store.putValue({
    userId: USER,
    fieldId: 'field-ethnicity',
    value: ['a'],
    visibility: 'hidden',
  });
  await store.putValue({
    userId: USER,
    fieldId: 'field-interests',
    value: ['climbing'],
    visibility: 'public',
  });

  return { store, profiles, privacy, relations, stats };
}

const keys = (fields: { fieldKey: string }[]) => fields.map((field) => field.fieldKey).toSorted();

describe('the owner', () => {
  it('sees every answer, including the hidden one', async () => {
    const { profiles } = await harness();
    const own = await profiles.read({ userId: USER });

    expect(keys(own.fields)).toEqual(['ethnicity', 'intentions', 'interests', 'occupation']);
    // And with their visibility, because they are the one editing it.
    expect(own.fields.find((field) => field.fieldKey === 'ethnicity')?.visibility).toBe('hidden');
  });

  it('is told which of their answers are sensitive, so the show/hide control renders', async () => {
    const { profiles } = await harness();
    const own = await profiles.read({ userId: USER });

    expect(own.fields.find((field) => field.fieldKey === 'ethnicity')?.sensitive).toBe(true);
    expect(own.fields.find((field) => field.fieldKey === 'occupation')?.sensitive).toBe(false);
  });
});

describe('a stranger', () => {
  it('does not receive a hidden field at all', async () => {
    const { profiles } = await harness();
    const seen = await profiles.preview(OTHER, USER);

    // The criterion, stated exactly: absent, not flagged.
    expect(keys(seen.fields)).not.toContain('ethnicity');
    expect(JSON.stringify(seen)).not.toContain('ethnicity');
  });

  it('does not receive a `matches` field either, until something says they match', async () => {
    const { profiles } = await harness();
    const seen = await profiles.preview(OTHER, USER);

    expect(seen.viewerRelation).toBe('stranger');
    expect(keys(seen.fields)).toEqual(['interests', 'occupation']);
  });

  it('never learns the visibility of what they did receive', async () => {
    const { profiles } = await harness();
    const seen = await profiles.preview(OTHER, USER);

    for (const field of seen.fields) {
      expect(Object.keys(field).toSorted()).toEqual(['fieldKey', 'value']);
    }
  });
});

describe('a match', () => {
  it('receives the `matches` field and still not the hidden one', async () => {
    const { profiles } = await harness({ matched: true });
    const seen = await profiles.preview(OTHER, USER);

    expect(seen.viewerRelation).toBe('match');
    expect(keys(seen.fields)).toEqual(['intentions', 'interests', 'occupation']);
  });
});

describe('the section switches', () => {
  it('`hideInterests` removes the whole interests section from a viewer', async () => {
    const { store, profiles } = await harness({ matched: true });
    await store.upsert(USER, {
      privacy: {
        hideGroups: false,
        hideInterests: true,
        dmControl: 'anyone',
        hideStats: false,
      },
    });

    const seen = await profiles.preview(OTHER, USER);
    expect(keys(seen.fields)).not.toContain('interests');
    // It is a *section* rule, by the catalogue's own `section` column, so an
    // administrator moving a field under Interests moves it under the switch.
    expect(profileFieldSeed('interests')?.section).toBe('interests');
    // And it does not touch answers outside that section.
    expect(keys(seen.fields)).toContain('occupation');
  });

  it('`hideInterests` does not hide anything from the owner', async () => {
    const { store, profiles } = await harness();
    await store.upsert(USER, {
      privacy: { hideGroups: false, hideInterests: true, dmControl: 'anyone', hideStats: false },
    });

    expect(keys((await profiles.read({ userId: USER })).fields)).toContain('interests');
  });

  it('`hideStats` removes the activity statistics from a viewer', async () => {
    const { store, profiles } = await harness();

    expect((await profiles.preview(OTHER, USER)).stats).toEqual([
      { key: 'member_since', value: '2024-03-01' },
    ]);

    await store.upsert(USER, {
      privacy: { hideGroups: false, hideInterests: false, dmControl: 'anyone', hideStats: true },
    });
    expect((await profiles.preview(OTHER, USER)).stats).toEqual([]);
  });
});

describe('the preview is the public route', () => {
  it('gives the owner exactly what a stranger gets when asked for one', async () => {
    const { profiles } = await harness();

    const asStranger = await profiles.preview(USER, USER, 'stranger');
    const actualStranger = await profiles.preview(OTHER, USER);

    expect(asStranger.fields).toEqual(actualStranger.fields);
    expect(asStranger.viewerRelation).toBe('stranger');
  });

  it('cannot make a real viewer more privileged than they are', async () => {
    // `forceRelation` is consulted only for the owner's own id. A stranger
    // asking to be previewed "as a match" is still a stranger.
    const { profiles } = await harness();
    const seen = await profiles.preview(OTHER, USER, 'match');

    expect(seen.viewerRelation).toBe('stranger');
    expect(keys(seen.fields)).not.toContain('intentions');
  });
});

describe('who may open the profile at all', () => {
  it('refuses a logged-out visitor', async () => {
    const { privacy } = await harness();
    expect(await privacy.canView(null, USER)).toBe(false);
  });

  it('refuses a viewer a block contributor names', async () => {
    const { profiles, relations } = await harness();
    relations.register({ name: 'test-social', isBlocked: async () => true });

    await expect(profiles.preview(OTHER, USER)).rejects.toThrow(/not visible/u);
    // The owner is never blocked from their own profile.
    await expect(profiles.preview(USER, USER)).resolves.toBeDefined();
  });

  it('refuses a viewer when the block contributor cannot answer', async () => {
    // Fails *closed*, unlike `isMatch`: serving a profile to somebody who
    // blocked its owner is the outcome that cannot be taken back.
    const { profiles, relations } = await harness();
    relations.register({
      name: 'broken-social',
      isBlocked: async () => {
        throw new Error('social is down');
      },
    });

    await expect(profiles.preview(OTHER, USER)).rejects.toThrow(/not visible/u);
  });

  it('treats a viewer as a stranger when the match contributor cannot answer', async () => {
    // Fails closed in the other direction, which for `isMatch` means showing
    // less rather than refusing outright.
    const { profiles, relations } = await harness();
    relations.register({
      name: 'broken-dating',
      isMatch: async () => {
        throw new Error('dating is down');
      },
    });

    const seen = await profiles.preview(OTHER, USER);
    expect(seen.viewerRelation).toBe('stranger');
    expect(keys(seen.fields)).not.toContain('intentions');
  });
});
