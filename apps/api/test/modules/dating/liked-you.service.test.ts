/**
 * Liked You (P68 · `DATE-5`; ADR-076 §7) — the acceptance "blurred vs full
 * response shape", over the service: the same population answers two shapes
 * depending on `can('dating.liked_you.full')`, and the blurred one carries
 * nothing that identifies anybody, parsed with the contracts schema so a field
 * that leaked would fail `.strict()`.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  DatingLikedYouBlurredPageSchema,
  DatingLikedYouFullPageSchema,
  DatingLikedYouPageSchema,
} from '@jeiger/contracts';

import type { IncomingLike } from '../../../src/modules/dating/consumables/dating-consumables.store.js';
import { LikedYouService } from '../../../src/modules/dating/consumables/liked-you.service.js';
import {
  ALICE,
  BOB,
  CARA,
  candidateFacts,
  DAN,
  FakeDatingProfiles,
  FakeResolver,
  FakeSocialGraph,
  NOW,
  VIEWER,
} from './support/dating-fakes.js';
import { FakeScopedConfig } from './support/swipe-fakes.js';

const actor = {
  userId: VIEWER,
  entitlement: { userId: VIEWER, audience: 'consumer' as const, country: 'GB' },
};
const at = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000);

class FakeFlags {
  on = true;
  async isOn(): Promise<boolean> {
    return this.on;
  }
}

let incoming: IncomingLike[];
let flags: FakeFlags;
let resolver: FakeResolver;
let profiles: FakeDatingProfiles;
let social: FakeSocialGraph;
let service: LikedYouService;

beforeEach(() => {
  incoming = [
    { likerId: ALICE, likedAt: at(1), signal: null },
    {
      likerId: BOB,
      likedAt: at(30),
      signal: {
        kind: 'note',
        noteText: 'Love the jazz photo',
        anchor: { kind: 'photo', id: 'm1' },
        createdAt: at(30),
      },
    },
    {
      likerId: CARA,
      likedAt: at(60),
      signal: { kind: 'superswipe', noteText: null, anchor: null, createdAt: at(60) },
    },
    { likerId: DAN, likedAt: at(90), signal: null },
  ];
  flags = new FakeFlags();
  resolver = new FakeResolver();
  profiles = new FakeDatingProfiles();
  profiles.candidates.set(
    ALICE,
    candidateFacts({
      userId: ALICE,
      displayName: 'Alice',
      verified: true,
      answers: [{ key: 'birthdate', type: 'date', value: '1996-01-01' }],
    }),
  );
  profiles.candidates.set(BOB, candidateFacts({ userId: BOB, displayName: 'Bob' }));
  profiles.candidates.set(
    CARA,
    candidateFacts({
      userId: CARA,
      displayName: 'Cara',
      location: { lat: 48.8566, lon: 2.3522, locationId: 'paris' },
    }),
  );
  profiles.candidates.set(DAN, candidateFacts({ userId: DAN, displayName: 'Dan' }));
  social = new FakeSocialGraph();
  const store = { incomingLikes: async () => incoming };
  service = new LikedYouService(
    store as never,
    flags as never,
    resolver as never,
    new FakeScopedConfig() as never,
    profiles,
    social,
  );
});

describe('full — dating.liked_you.full', () => {
  it('shows everyone, Notes and SuperSwipes first, then newest', async () => {
    const page = await service.page(actor, {}, NOW);
    const parsed = DatingLikedYouFullPageSchema.parse(page);
    expect(parsed.items.map((item) => item.userId)).toEqual([BOB, CARA, ALICE, DAN]);
    expect(parsed.items[0]).toMatchObject({
      displayName: 'Bob',
      signal: 'note',
      note: { text: 'Love the jazz photo', anchor: { kind: 'photo', id: 'm1' } },
    });
    expect(parsed.items.find((item) => item.userId === ALICE)).toMatchObject({
      age: 30,
      verified: true,
      distanceKm: 0,
    });
    expect(parsed.items.find((item) => item.userId === CARA)?.distanceKm).toBeGreaterThan(300);
    expect(parsed.total).toBe(4);
  });

  it('applies the basic filters, an unknown value never passing a bound on it', async () => {
    const verified = await service.page(actor, { verifiedOnly: true }, NOW);
    expect(verified.items.map((item) => ('userId' in item ? item.userId : null))).toEqual([ALICE]);
    const near = await service.page(actor, { maxDistanceKm: 50 }, NOW);
    expect(near.total).toBe(3);
    const aged = await service.page(actor, { minAge: 25, maxAge: 35 }, NOW);
    expect(aged.total).toBe(1);
    const notes = await service.page(actor, { signal: 'note' }, NOW);
    expect(notes.total).toBe(1);
  });

  it('pages with a cursor that resumes exactly after the last item', async () => {
    const first = await service.page(actor, { limit: 2 }, NOW);
    expect(first.nextCursor).not.toBeNull();
    const second = await service.page(
      actor,
      { limit: 2, cursor: first.nextCursor ?? undefined },
      NOW,
    );
    const ids = [...first.items, ...second.items].map((item) =>
      'userId' in item ? item.userId : '',
    );
    expect(ids).toEqual([BOB, CARA, ALICE, DAN]);
    expect(second.nextCursor).toBeNull();
  });
});

describe('blurred — without the grant', () => {
  beforeEach(() => resolver.deny('dating.liked_you.full'));

  it('answers the count and, per like, only what it carried and when', async () => {
    const page = await service.page(actor, { limit: 3 }, NOW);
    const parsed = DatingLikedYouBlurredPageSchema.parse(page);
    expect(parsed).toEqual({
      mode: 'blurred',
      total: 4,
      items: [
        { signal: 'note', likedAt: at(30).toISOString() },
        { signal: 'superswipe', likedAt: at(60).toISOString() },
        { signal: null, likedAt: at(1).toISOString() },
      ],
      nextCursor: null,
      reason: 'plan',
    });
    const text = JSON.stringify(page);
    for (const secret of [ALICE, BOB, CARA, DAN, 'Alice', 'Love the jazz photo', 'm1']) {
      expect(text).not.toContain(secret);
    }
  });

  it('ignores the filters rather than answer questions about a hidden population', async () => {
    const page = await service.page(actor, { verifiedOnly: true, maxDistanceKm: 1 }, NOW);
    expect(page.total).toBe(4);
  });
});

describe('who is left out', () => {
  it('drops anyone blocked, with no profile, or hidden by Date Mode off', async () => {
    social.blocked = [ALICE];
    profiles.candidates.delete(DAN);
    profiles.candidates.set(BOB, candidateFacts({ userId: BOB, datingEnabled: false }));
    const page = await service.page(actor, {}, NOW);
    expect(DatingLikedYouPageSchema.parse(page).total).toBe(1);
  });

  it('refuses rather than show a blocked person when the block list is down', async () => {
    social.throws = true;
    await expect(service.page(actor, {}, NOW)).rejects.toMatchObject({ reason: 'unavailable' });
  });

  it('is off behind its flag, and for a viewer with Date Mode off', async () => {
    flags.on = false;
    await expect(service.page(actor, {}, NOW)).rejects.toMatchObject({
      details: { reason: 'flag' },
    });
    flags.on = true;
    profiles.viewer = null;
    await expect(service.page(actor, {}, NOW)).rejects.toMatchObject({ reason: 'mode' });
  });
});
