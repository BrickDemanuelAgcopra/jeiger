/**
 * P48 · TASK-048 — "Who will be there" and the attendee insights (`RSVP-1`;
 * feature map §14 row 3).
 *
 * The acceptance criterion **"free user sees limited attendee list"** is the
 * first `describe`: a viewer the pipeline refuses `attendee_list.full` gets the
 * counts, `rsvp.limited_attendee_preview` names and the `upgradePath`; a viewer
 * it allows gets every name and no answers; an editor or host gets everything.
 *
 * The insights follow: the same audience, and the aggregation rule
 * (`rsvp.insights_min_cohort`) on every number.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deny } from '@jeiger/contracts';

import {
  actor,
  ALICE,
  BOB,
  CAROL,
  EVENT,
  harness,
  HOST,
  NOW,
  ORGANIZER,
  person,
  refusal,
  STRANGER,
  type Harness,
} from './support/rsvp-fakes.js';

let h: Harness;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  h = harness();
});

async function crowd(going: number, maybes = 0): Promise<void> {
  for (let n = 1; n <= going; n += 1) {
    h.store.seed(person(n), 'going', n === 1 ? 1 : 0);
    h.names.set(person(n), `Person ${n}`);
  }
  for (let n = 1; n <= maybes; n += 1) h.store.seed(person(100 + n), 'maybe');
}

describe('free user sees a limited attendee list', () => {
  beforeEach(async () => {
    await h.open({ capacity: 50 });
    await crowd(8, 2);
    h.store.seed(ALICE, 'not_going');
    const answered = h.store.seed(BOB, 'going');
    answered.answers = [{ questionId: 'diet', value: 'vegan' }];
  });

  it('gives counts, the first names only, and the upgrade path', async () => {
    h.denied.set('attendee_list.full', deny('plan', { upgradePath: '/plans/plus' }));
    h.config['rsvp.limited_attendee_preview'] = 3;

    const view = await h.lists.list(actor(CAROL), EVENT);

    expect(view).toMatchObject({
      detail: 'limited',
      goingCount: 9,
      maybeCount: 2,
      headcount: 10,
      capacity: 50,
      upgradePath: '/plans/plus',
    });
    expect(view.attendees).toHaveLength(3);
    expect(view.attendees.every((attendee) => attendee.answers === undefined)).toBe(true);
    // Asked as a peek: rendering a list spends nothing.
    expect(h.resolver.can).toHaveBeenCalledWith(expect.anything(), 'attendee_list.full', {
      consume: false,
    });
  });

  it('gives a full-list subscriber every Yes and Maybe, without answers or cancellations', async () => {
    const view = await h.lists.list(actor(CAROL), EVENT);

    expect(view.detail).toBe('full');
    expect(view.upgradePath).toBeUndefined();
    expect(view.attendees).toHaveLength(11);
    expect(view.attendees.map((attendee) => attendee.status)).not.toContain('not_going');
    expect(view.attendees.find((attendee) => attendee.userId === BOB)?.answers).toBeUndefined();
    // Going first.
    expect(view.attendees.at(-1)?.status).toBe('maybe');
  });

  it('gives the organizer and a host everything, answers and cancellations included', async () => {
    h.denied.set('attendee_list.full', deny('plan'));
    for (const viewer of [ORGANIZER, HOST]) {
      // oxlint-disable-next-line no-await-in-loop
      const view = await h.lists.list(actor(viewer), EVENT);
      expect(view.detail).toBe('organizer');
      expect(view.attendees).toHaveLength(12);
      expect(view.attendees.find((attendee) => attendee.userId === BOB)?.answers).toEqual([
        { questionId: 'diet', value: 'vegan' },
      ]);
    }
  });

  it('names a person with no display name as null rather than inventing one', async () => {
    const view = await h.lists.list(actor(CAROL), EVENT);
    expect(
      view.attendees.find((attendee) => attendee.userId === person(101))?.displayName,
    ).toBeNull();
  });

  it('is a 404 to somebody who may not see the event', async () => {
    expect((await refusal(() => h.lists.list(actor(STRANGER), EVENT))).reason).toBe('not_found');
  });
});

describe('insights under the aggregation rule', () => {
  beforeEach(async () => {
    await h.open({ capacity: 50 });
  });

  it('is refused to a limited viewer with the pipeline’s reason', async () => {
    h.denied.set('attendee_list.full', deny('plan', { upgradePath: '/plans/plus' }));
    const refused = await refusal(() => h.insights.insights(actor(CAROL), EVENT, NOW));
    expect(refused).toMatchObject({
      reason: 'capability',
      details: { featureKey: 'attendee_list.full', reason: 'plan', upgradePath: '/plans/plus' },
    });
  });

  it('withholds every figure fewer than k people make up', async () => {
    await crowd(4);
    for (let n = 1; n <= 4; n += 1) {
      h.attributes.set(person(n), { ageYears: 30, gender: 'woman', interests: ['chess'] });
    }
    h.ownInterests.set(ORGANIZER, ['chess']);
    h.store.firstTimerCount = 4;

    const view = await h.insights.insights(actor(ORGANIZER), EVENT, NOW);
    expect(view).toMatchObject({
      goingCount: 4,
      firstTimers: null,
      sharedInterestCount: null,
      sharedInterests: null,
      ageBands: null,
      genders: null,
      minCohort: 5,
    });
  });

  it('reports bands of k or more and suppresses the smaller ones', async () => {
    await crowd(12);
    for (let n = 1; n <= 6; n += 1) {
      h.attributes.set(person(n), { ageYears: 29, gender: 'woman', interests: ['chess', 'go'] });
    }
    for (let n = 7; n <= 11; n += 1) {
      h.attributes.set(person(n), { ageYears: 41, gender: 'man', interests: ['chess'] });
    }
    h.attributes.set(person(12), { ageYears: 16, gender: 'non_binary', interests: ['go'] });
    h.ownInterests.set(CAROL, ['chess', 'go']);
    h.store.firstTimerCount = 7;

    const view = await h.insights.insights(actor(CAROL), EVENT, NOW);

    expect(view.firstTimers).toBe(7);
    expect(view.sharedInterestCount).toBe(12);
    expect(view.sharedInterests).toEqual({
      rows: [
        { key: 'chess', count: 11 },
        { key: 'go', count: 7 },
      ],
      suppressed: 0,
    });
    // The sixteen-year-old is in no age band at all.
    expect(view.ageBands).toEqual({
      rows: [
        { key: '25-34', count: 6 },
        { key: '35-44', count: 5 },
      ],
      suppressed: 0,
    });
    expect(view.genders).toEqual({
      rows: [
        { key: 'woman', count: 6 },
        { key: 'man', count: 5 },
      ],
      suppressed: 1,
    });
  });

  it('leaves the viewer out of the room they are comparing themselves with', async () => {
    await crowd(5);
    h.store.seed(ALICE, 'going');
    for (let n = 1; n <= 5; n += 1) h.attributes.set(person(n), { gender: 'woman', interests: [] });
    h.attributes.set(ALICE, { gender: 'woman', interests: [] });

    const view = await h.insights.insights(actor(ALICE), EVENT, NOW);
    expect(view.genders?.rows).toEqual([{ key: 'woman', count: 5 }]);
    expect(h.profileAttributes.publicAttributesOf).toHaveBeenCalledWith(
      expect.not.arrayContaining([ALICE]),
      NOW,
    );
  });

  it('counts only Yes answers, and only what the profile port calls public', async () => {
    await crowd(5, 5);
    // Nobody's attributes are public: the port answers with an empty map.
    const view = await h.insights.insights(actor(HOST), EVENT, NOW);
    expect(view.goingCount).toBe(5);
    expect(view.genders).toBeNull();
    expect(h.profileAttributes.publicAttributesOf.mock.calls[0]?.[0]).toHaveLength(5);
  });
});
