/**
 * `InstantMatchService` (P87c · `EVT-10`; ADR-108): a code shown at an event
 * and scanned by another attendee becomes one match with a chat — and every
 * way it does not.
 *
 * The real `MatchService` and the real `SwipeService` are wired underneath,
 * because the claims worth checking are the seams: that **no like is written**,
 * that the match records where it came from, that the code is spent exactly
 * once, and that Date Mode and a block refuse through the engine's own
 * question rather than a second opinion.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import type {
  EventRsvpFacts,
  EventRsvpsPort,
} from '../../../src/modules/event/rsvps/event-rsvps.port.js';

import { ConfigValueUnavailableError } from '../../../src/modules/config/config-store.types.js';
import { DatingRejectedError } from '../../../src/modules/dating/dating-errors.js';
import { InstantMatchService } from '../../../src/modules/dating/instant-match/instant-match.service.js';
import {
  hashDatingCode,
  mintDatingCode,
} from '../../../src/modules/dating/instant-match/dating-code.token.js';
import type { EventDatingCodeRow } from '../../../src/modules/dating/instant-match/event-dating-code.entity.js';
import { MatchService } from '../../../src/modules/dating/matches/match.service.js';
import { LikeQuotaService } from '../../../src/modules/dating/swipes/like-quota.service.js';
import { SwipeService } from '../../../src/modules/dating/swipes/swipe.service.js';
import { QuotaService } from '../../../src/modules/entitlement/quota/quota.service.js';
import {
  ALICE,
  BOB,
  candidateFacts,
  FakeDatingEvents,
  FakeDatingProfiles,
  FakeResolver,
  FakeSocialGraph,
  FakeVisibilityStore,
  viewerFacts,
} from './support/dating-fakes.js';
import {
  FakeDatingLikes,
  FakeFlags,
  FakeMatchChats,
  FakeMatchEvents,
  FakeMatchNotifications,
  FakeMatchStore,
  FakeQueues,
  FakeTrustReports,
} from './support/match-fakes.js';
import { FakeQuotaRedis } from '../entitlement/support/fakes.js';
import { FakeScopedConfig, FakeSwipeLog, FakeSwipeStore } from './support/swipe-fakes.js';

const EVENT_ID = '11111111-0000-4000-8000-000000000001';
/** 19:00 with a two-hour run: the default window is 18:00 → 45:00 the next day. */
const STARTS_AT = new Date('2026-10-02T19:00:00.000Z');
const DURING = new Date('2026-10-02T20:00:00.000Z');

const actorOf = (userId: string) => ({
  userId,
  entitlement: { userId, audience: 'consumer' as const, country: 'GB' },
});

function matchFacts(userId: string, datingEnabled = true) {
  return {
    userId,
    datingEnabled,
    gender: 'woman',
    orientations: ['straight'],
    openingMoves: 0,
    country: 'GB',
  };
}

class FakeEventRsvps implements EventRsvpsPort {
  facts: EventRsvpFacts | undefined = {
    eventId: EVENT_ID,
    type: 'standard',
    status: 'published',
    groupId: null,
    organizerUserId: null,
    title: 'Quiz night',
    startsAt: STARTS_AT,
    durationMin: 120,
    timezone: 'Europe/London',
    cancelReason: null,
    isPaid: false,
    currency: 'GBP',
  };
  /** Ids this viewer may not see the event as. */
  hiddenFrom = new Set<string>();

  async factsFor(): Promise<EventRsvpFacts | undefined> {
    return this.facts;
  }

  async visibleTo(viewerId: string | null): Promise<EventRsvpFacts | undefined> {
    return viewerId !== null && this.hiddenFrom.has(viewerId) ? undefined : this.facts;
  }

  async roleOf(): Promise<'editor' | 'host' | 'none'> {
    return 'none';
  }
}

class FakeAttendance {
  readonly attending = new Set<string>();
  throws = false;

  async attendingAmong(_eventId: string, userIds: readonly string[]): Promise<Set<string>> {
    if (this.throws) throw new Error('rsvps are down');
    return new Set(userIds.filter((id) => this.attending.has(id)));
  }
}

class FakeInstantMatchStore {
  readonly rows = new Map<string, EventDatingCodeRow>();
  private sequence = 0;

  async mint(
    eventId: string,
    userId: string,
    tokenHash: string,
    now: Date,
  ): Promise<EventDatingCodeRow> {
    const existing = [...this.rows.values()].find(
      (row) => row.eventId === eventId && row.userId === userId,
    );
    this.sequence += 1;
    const row = {
      id: existing?.id ?? `22222222-0000-4000-8000-${String(this.sequence).padStart(12, '0')}`,
      eventId,
      userId,
      tokenHash,
      issuedAt: now,
      usedAt: null,
      usedBy: null,
      matchId: null,
      createdAt: now,
      updatedAt: now,
    } as EventDatingCodeRow;
    this.rows.set(row.id, row);
    return row;
  }

  async findByHash(eventId: string, tokenHash: string): Promise<EventDatingCodeRow | undefined> {
    return [...this.rows.values()].find(
      (row) => row.eventId === eventId && row.tokenHash === tokenHash,
    );
  }

  async claim(
    _manager: unknown,
    codeId: string,
    usedBy: string,
    matchId: string,
    now: Date,
  ): Promise<boolean> {
    const row = this.rows.get(codeId);
    if (row === undefined || row.usedAt !== null) return false;
    this.rows.set(codeId, { ...row, usedAt: now, usedBy, matchId });
    return true;
  }
}

let codes: FakeInstantMatchStore;
let config: FakeScopedConfig;
let flags: FakeFlags;
let attendance: FakeAttendance;
let events: FakeEventRsvps;
let profiles: FakeDatingProfiles;
let social: FakeSocialGraph;
let matchStore: FakeMatchStore;
let swipeStore: FakeSwipeStore;
let chats: FakeMatchChats;
let matchEvents: FakeMatchEvents;
let datingEvents: FakeDatingEvents;
let matches: MatchService;
let swipes: SwipeService;
let service: InstantMatchService;

beforeEach(() => {
  codes = new FakeInstantMatchStore();
  config = new FakeScopedConfig();
  config.unavailable = (key) => new ConfigValueUnavailableError(key);
  config.set('dating.daily_like_quota', 'global', 3);
  flags = new FakeFlags();
  flags.on.set('instant_match', true);
  attendance = new FakeAttendance();
  attendance.attending.add(ALICE).add(BOB);
  events = new FakeEventRsvps();

  profiles = new FakeDatingProfiles();
  profiles.viewer = viewerFacts();
  profiles.candidates.set(ALICE, candidateFacts({ userId: ALICE }));
  profiles.candidates.set(BOB, candidateFacts({ userId: BOB }));
  profiles.matchFacts.set(ALICE, matchFacts(ALICE));
  profiles.matchFacts.set(BOB, matchFacts(BOB));
  social = new FakeSocialGraph();

  matchStore = new FakeMatchStore();
  chats = new FakeMatchChats();
  matchEvents = new FakeMatchEvents();
  matches = new MatchService(
    matchStore as never,
    config as never,
    flags as never,
    new FakeResolver() as never,
    new FakeQueues() as never,
    new FakeMatchNotifications() as never,
    matchEvents as never,
    profiles,
    new FakeDatingLikes(),
    chats,
    new FakeTrustReports() as never,
    new FakeVisibilityStore() as never,
  );

  swipeStore = new FakeSwipeStore();
  datingEvents = new FakeDatingEvents();
  const resolver = new FakeResolver();
  resolver.deny('dating.likes.unlimited');
  swipes = new SwipeService(
    swipeStore as never,
    new FakeSwipeLog() as never,
    new LikeQuotaService(
      new QuotaService(new FakeQuotaRedis() as never, config as never),
      config as never,
      resolver as never,
    ),
    datingEvents as never,
    config as never,
    resolver as never,
    profiles,
    social,
  );

  service = new InstantMatchService(
    codes as never,
    config as never,
    flags as never,
    attendance as never,
    matches,
    swipes,
    events,
    profiles,
  );
});

/** Alice shows a code; Bob scans it. */
async function shown(now = DURING): Promise<string> {
  const code = await service.mint(actorOf(ALICE), EVENT_ID, now);
  return code.code;
}

const scan = async (code: string, now = DURING) => service.scan(actorOf(BOB), EVENT_ID, code, now);

const refusal = async (run: () => Promise<unknown>): Promise<DatingRejectedError> => {
  try {
    await run();
  } catch (error) {
    if (error instanceof DatingRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

describe('minting a code', () => {
  it('hands the code over once and stores only its hash', async () => {
    const minted = await service.mint(actorOf(ALICE), EVENT_ID, DURING);
    expect(minted.code).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    const stored = [...codes.rows.values()];
    expect(stored).toHaveLength(1);
    expect(stored[0]?.tokenHash).toBe(hashDatingCode(minted.code));
    expect(JSON.stringify(stored)).not.toContain(minted.code);
  });

  it('replaces the previous code, so a screenshot stops working', async () => {
    const first = await shown();
    const second = await shown();
    expect(second).not.toBe(first);
    expect(codes.rows.size).toBe(1);
    await expect(refusal(async () => scan(first))).resolves.toMatchObject({
      reason: 'not_found',
    });
    await expect(scan(second)).resolves.toMatchObject({ created: true });
  });

  it('answers the window rather than enforcing it, so a screen can say when', async () => {
    const early = new Date(STARTS_AT.getTime() - 5 * 3_600_000);
    const minted = await service.mint(actorOf(ALICE), EVENT_ID, early);
    expect(minted.open).toBe(false);
    expect(minted.opensAt).toBe(new Date(STARTS_AT.getTime() - 3_600_000).toISOString());
    expect(minted.closesAt).not.toBeNull();
  });

  it('refuses with the flag off, with Date Mode off, and off the attendee list', async () => {
    flags.on.delete('instant_match');
    expect((await refusal(async () => shown())).details).toMatchObject({ reason: 'flag' });

    flags.on.set('instant_match', true);
    profiles.viewer = viewerFacts({ datingEnabled: false });
    expect((await refusal(async () => shown())).details).toMatchObject({ reason: 'mode' });

    profiles.viewer = viewerFacts();
    attendance.attending.delete(ALICE);
    expect((await refusal(async () => shown())).details).toMatchObject({
      reason: 'scanner_not_attending',
    });
  });

  it('refuses a kind the rules do not admit', async () => {
    events.facts = { ...(events.facts as EventRsvpFacts), type: 'date' };
    expect((await refusal(async () => shown())).details).toMatchObject({
      reason: 'event_not_eligible',
    });
  });

  it('is 404 for an event this account may not see', async () => {
    events.hiddenFrom.add(ALICE);
    expect((await refusal(async () => shown())).reason).toBe('not_found');
  });
});

describe('scanning a code', () => {
  it('opens one match, with a chat, from a scan at this event', async () => {
    const result = await scan(await shown());

    expect(result.created).toBe(true);
    expect(result.match.otherUserId).toBe(ALICE);
    expect(result.match.origin).toBe('event_qr');
    expect(result.match.originEventId).toBe(EVENT_ID);
    expect(result.match.conversationId).not.toBeNull();
    expect(chats.opened).toHaveLength(1);
    expect(matchEvents.created).toHaveLength(1);
  });

  it('writes no like — nobody liked anybody', async () => {
    await scan(await shown());
    expect(swipeStore.rows.size).toBe(0);
    expect(datingEvents.swipes).toHaveLength(0);
  });

  it('spends the code, and answers the same match to the same scanner again', async () => {
    const code = await shown();
    const first = await scan(code);
    const again = await scan(code);

    expect(again.created).toBe(false);
    expect(again.match.id).toBe(first.match.id);
    expect(matchStore.rows.size).toBe(1);
    // One chat, one `match.created`: the effects ran once (`attachConversation`).
    expect(chats.opened).toHaveLength(1);
    expect(matchEvents.created).toHaveLength(1);
  });

  it('refuses a code somebody else already spent', async () => {
    const code = await shown();
    await scan(code);
    const row = [...codes.rows.values()][0];
    codes.rows.set(row?.id ?? '', { ...(row as EventDatingCodeRow), usedBy: ALICE });

    expect((await refusal(async () => scan(code))).details).toMatchObject({ reason: 'code_used' });
  });

  it('refuses, and makes no match, when another scanner claims the code first', async () => {
    // The race the single-use guarantee is about: two people present one code
    // and both pass every check, so the conditional claim inside the insert's
    // transaction is the only thing between them. A claim that loses must take
    // the match with it.
    const code = await shown();
    codes.claim = async () => false;

    expect((await refusal(async () => scan(code))).details).toMatchObject({ reason: 'code_used' });
    expect(matchStore.rows.size).toBe(0);
    expect(chats.opened).toHaveLength(0);
    expect(matchEvents.created).toHaveLength(0);
  });

  it('refuses a forged code, a foreign one and one of the wrong shape alike', async () => {
    await shown();
    // The wrong shape (refused before any lookup) and a real code that names
    // nothing here answer identically — telling them apart would tell somebody
    // which guesses were close (ADR-054).
    const [malformed, foreign] = await Promise.all([
      refusal(async () => scan('not-a-code')),
      refusal(async () => scan(mintDatingCode().code)),
    ]);
    expect(malformed.reason).toBe('not_found');
    expect(foreign.reason).toBe('not_found');
    expect(foreign.message).toBe(malformed.message);
  });

  it('refuses your own code', async () => {
    const code = await shown();
    expect(
      (await refusal(async () => service.scan(actorOf(ALICE), EVENT_ID, code, DURING))).reason,
    ).toBe('invalid');
  });

  it('refuses outside the window, on both sides', async () => {
    const code = await shown();
    const before = new Date(STARTS_AT.getTime() - 2 * 3_600_000);
    const after = new Date(STARTS_AT.getTime() + 40 * 3_600_000);
    expect((await refusal(async () => scan(code, before))).details).toMatchObject({
      reason: 'not_open',
      opensAt: new Date(STARTS_AT.getTime() - 3_600_000).toISOString(),
    });
    expect((await refusal(async () => scan(code, after))).details).toMatchObject({
      reason: 'closed',
    });
  });

  it('refuses the scanner who is not on the list before it looks the code up', async () => {
    const code = await shown();
    attendance.attending.delete(BOB);
    expect((await refusal(async () => scan(code))).details).toMatchObject({
      reason: 'scanner_not_attending',
    });
    // And the code is untouched: a refusal before the lookup spends nothing.
    expect([...codes.rows.values()][0]?.usedAt).toBeNull();
  });

  it('refuses a holder who has left the attendee list since minting', async () => {
    const code = await shown();
    attendance.attending.delete(ALICE);
    expect((await refusal(async () => scan(code))).details).toMatchObject({
      reason: 'holder_not_attending',
    });
  });

  it('refuses rather than guesses when the attendee list cannot be read', async () => {
    const code = await shown();
    attendance.throws = true;
    // Not `scanner_not_attending`: an empty list would read as "you are not on
    // it" to somebody standing in the room.
    expect((await refusal(async () => scan(code))).reason).toBe('unavailable');
  });

  it('refuses through the engine’s own question when Date Mode is off or a block stands', async () => {
    const code = await shown();
    profiles.candidates.set(ALICE, candidateFacts({ userId: ALICE, datingEnabled: false }));
    expect((await refusal(async () => scan(code))).reason).toBe('not_found');

    profiles.candidates.set(ALICE, candidateFacts({ userId: ALICE }));
    social.blockedPairs = [[ALICE, BOB]];
    expect((await refusal(async () => scan(code))).reason).toBe('not_found');
    expect(matchStore.rows.size).toBe(0);
  });

  it('refuses with the flag off, and the code stays unspent', async () => {
    const code = await shown();
    flags.on.delete('instant_match');
    expect((await refusal(async () => scan(code))).details).toMatchObject({ reason: 'flag' });
    expect([...codes.rows.values()][0]?.usedAt).toBeNull();
  });

  it('keeps an existing match’s row, origin and timer, and still spends the code', async () => {
    // These two matched on a mutual like first; meeting again does not rewrite
    // where they met, and does not make a second relation.
    const likes = new FakeDatingLikes();
    likes.setMutual(ALICE, BOB);
    (matches as unknown as { likes: FakeDatingLikes }).likes = likes;
    const liked = await matches.createFromMutualLike(ALICE, BOB, DURING);
    expect('match' in liked).toBe(true);

    const result = await scan(await shown());
    expect(result.created).toBe(false);
    expect(result.match.origin).toBe('mutual_like');
    expect(result.match.originEventId).toBeNull();
    expect(matchStore.rows.size).toBe(1);
    expect([...codes.rows.values()][0]?.usedAt).not.toBeNull();
  });

  it('says nothing about a pair one of them ended', async () => {
    const code = await shown();
    const result = await scan(code);
    await matches.unmatch(actorOf(ALICE), result.match.id, {}, DURING);

    const second = await shown();
    // The same sentence a block gets: which of the two ended it is theirs.
    expect((await refusal(async () => scan(second))).reason).toBe('not_found');
  });
});

describe('a Bee proposal both people accepted (P105b · createFromBee)', () => {
  it('opens one match with the bee origin, a chat, and no like', async () => {
    const claimed: string[] = [];
    const result = await matches.createFromBee(
      { userA: ALICE, userB: BOB, claim: async (_manager, matchId) => void claimed.push(matchId) },
      DURING,
    );

    if (!('match' in result)) throw new Error('expected a match');
    expect(result.created).toBe(true);
    expect(result.match.origin).toBe('bee');
    expect(result.match.originEventId).toBeNull();
    expect(claimed).toEqual([result.match.id]);
    expect(chats.opened).toHaveLength(1);
    expect(matchEvents.created).toHaveLength(1);
    expect(swipeStore.rows.size).toBe(0);
  });

  it('takes the match back when the claim refuses', async () => {
    await expect(
      matches.createFromBee(
        {
          userA: ALICE,
          userB: BOB,
          claim: async () => {
            throw new Error('the proposal moved');
          },
        },
        DURING,
      ),
    ).rejects.toThrow('the proposal moved');
    expect(matchStore.rows.size).toBe(0);
    expect(chats.opened).toHaveLength(0);
    expect(matchEvents.created).toHaveLength(0);
  });

  it('refuses a pair with Date Mode off on either side', async () => {
    profiles.matchFacts.set(BOB, matchFacts(BOB, false));
    const result = await matches.createFromBee(
      { userA: ALICE, userB: BOB, claim: async () => undefined },
      DURING,
    );
    expect(result).toEqual({ skipped: 'mode_off' });
    expect(matchStore.rows.size).toBe(0);
  });
});
