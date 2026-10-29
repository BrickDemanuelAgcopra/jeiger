/**
 * P43's third acceptance criterion — **participant cap and anti-spam**
 * (`EVT-6`; PDD §21 `event.max_participants`).
 *
 * - **The cap** comes from config and is counted inside the add's transaction.
 * - **The anti-spam throttle** is per organizer, per UTC day, from config, and
 *   **fails closed** on a Redis error.
 * - **A duplicate contact** is a 409-shaped refusal, from the unique index.
 * - **A contact is sealed before it is stored and never audited.**
 * - **Only somebody who may change the event** may add, list or remove.
 * - **A Date Event invitee must be a match** while `date_event.require_match` is
 *   on (P61) — and with nothing registered to check, nobody is.
 * - **An invitee named by account must be invitable** (TASK-170, the #146
 *   review): a live account, not a host, not blocked either way — one refusal
 *   for every case, and a refusal whenever the answer cannot be had.
 */

import { describe, expect, it, vi } from 'vitest';

import { EventAccess } from '../../../src/modules/event/access/event-access.service.js';
import { EventRejectedError } from '../../../src/modules/event/event-errors.js';
import { DateEventMatchRegistry } from '../../../src/modules/event/participants/date-event-match.registry.js';
import { EventParticipantService } from '../../../src/modules/event/participants/event-participant.service.js';
import { InviteThrottle } from '../../../src/modules/event/participants/invite-throttle.js';
import {
  EVENT,
  eventRow,
  fakeAudit,
  fakeConfig,
  fakeDataSource,
  fakeEvents,
  FakeEventStore,
  fakeVault,
  MEMBER,
  ORGANIZER,
  OUTSIDER,
} from './support/event-fakes.js';

/** An in-memory Redis counter, optionally broken. */
class FakeRedis {
  readonly counts = new Map<string, number>();
  readonly expiries = new Map<string, number>();
  broken = false;

  async incr(key: string): Promise<number> {
    if (this.broken) throw new Error('redis unavailable');
    const next = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, next);
    return next;
  }

  async expire(key: string, seconds: number): Promise<number> {
    this.expiries.set(key, seconds);
    return 1;
  }

  async pttl(): Promise<number> {
    return 1_000;
  }
}

/** Who is a live account and who has blocked whom, for the add-by-account rule. */
function fakePeople() {
  const inactive = new Set<string>();
  const blocks: [string, string][] = [];
  return {
    inactive,
    blocks,
    accounts: { isActive: vi.fn(async (id: string) => !inactive.has(id)) },
    graph: {
      isBlockedEitherWay: vi.fn(async (a: string, b: string) =>
        blocks.some(([x, y]) => (x === a && y === b) || (x === b && y === a)),
      ),
      blockedIdsFor: vi.fn(async () => []),
      areFriends: vi.fn(async () => false),
    },
  };
}

function build(
  store: FakeEventStore,
  config: Record<string, unknown> = {},
  redis = new FakeRedis(),
  people: ReturnType<typeof fakePeople> | { accounts: unknown; graph?: unknown } = fakePeople(),
) {
  const audit = fakeAudit();
  const events = fakeEvents();
  const vault = fakeVault();
  const rbac = { can: vi.fn(async () => false) };
  const groups = {
    contextFor: vi.fn(),
    contextsFor: vi.fn(),
    activeMemberIds: vi.fn(),
    isActiveMember: vi.fn(),
  };
  const access = new EventAccess(
    store as never,
    rbac as never,
    groups as never,
    {} as never,
    { isAccepted: async () => false, isLive: async () => false } as never,
    { isOn: async () => false } as never,
  );
  const throttle = new InviteThrottle(redis as never);
  const configStore = fakeConfig(config);
  const matches = new DateEventMatchRegistry(configStore);

  const service = new EventParticipantService(
    fakeDataSource(),
    store as never,
    access,
    configStore,
    throttle,
    audit as never,
    events as never,
    vault as never,
    matches,
    people.accounts as never,
    people.graph as never,
  );
  return { service, audit, events, vault, redis, throttle, matches };
}

/** The refusal itself, for its `details`. */
async function refusalOf(run: () => Promise<unknown>): Promise<EventRejectedError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof EventRejectedError) return error;
    throw error;
  }
  throw new Error('expected a rejection');
}

async function reasonOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof EventRejectedError) return error.reason;
    throw error;
  }
  throw new Error('expected a rejection');
}

const guest = (n: number) => ({ name: `Guest ${n}`, email: `guest${n}@example.test` });

describe('the participant cap (EVT-6, event.max_participants)', () => {
  it('accepts exactly the cap and refuses one more', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow());
    const { service } = build(store, { 'event.max_participants': 3 });

    for (const n of [1, 2, 3]) {
      // oxlint-disable-next-line no-await-in-loop -- sequential adds, as an organizer makes them
      await service.add(ORGANIZER, EVENT, guest(n));
    }
    expect(await reasonOf(() => service.add(ORGANIZER, EVENT, guest(4)))).toBe('too_many');
    expect(await store.participantsFor(EVENT)).toHaveLength(3);
  });

  it('reads the cap from config rather than a constant', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow());
    const { service } = build(store, { 'event.max_participants': 1 });

    await service.add(ORGANIZER, EVENT, guest(1));
    expect(await reasonOf(() => service.add(ORGANIZER, EVENT, guest(2)))).toBe('too_many');
  });
});

describe('the anti-spam throttle (event.participant_invites_per_day)', () => {
  it('refuses the organizer’s add past the daily ceiling, across events', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow());
    const second = 'eeeeeeee-0000-4000-8000-000000000002';
    store.seed(eventRow({ id: second }));
    const { service } = build(store, { 'event.participant_invites_per_day': 2 });

    await service.add(ORGANIZER, EVENT, guest(1));
    await service.add(ORGANIZER, second, guest(2));

    try {
      await service.add(ORGANIZER, EVENT, guest(3));
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({ reason: 'throttled', details: { limit: 2 } });
      expect((error as EventRejectedError).details?.['retryAfterSeconds']).toBeGreaterThan(0);
    }
  });

  it('counts per organizer, so one organizer’s volume does not refuse another', async () => {
    const redis = new FakeRedis();
    const throttle = new InviteThrottle(redis as never);

    expect((await throttle.consume(ORGANIZER, 1)).allowed).toBe(true);
    expect((await throttle.consume(ORGANIZER, 1)).allowed).toBe(false);
    expect((await throttle.consume(MEMBER, 1)).allowed).toBe(true);
  });

  it('fails closed when Redis cannot be reached', async () => {
    const redis = new FakeRedis();
    redis.broken = true;
    const decision = await new InviteThrottle(redis as never).consume(ORGANIZER, 200);
    expect(decision.allowed).toBe(false);
    expect(decision.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('keys the counter by the organizer and the UTC day, expiring with the day', async () => {
    const redis = new FakeRedis();
    const now = Date.UTC(2026, 8, 13, 15, 0, 0);
    await new InviteThrottle(redis as never).consume(ORGANIZER, 5, now);

    const [key] = [...redis.counts.keys()];
    expect(key).toBe(`event:invites:${ORGANIZER}:${Date.UTC(2026, 8, 13)}`);
    expect(redis.expiries.get(key as string)).toBe(86_400);
    // No contact anywhere in the key — Redis holds no encrypted column.
    expect(key).not.toContain('@');
  });

  it('is consulted before the cap, so a refused add still counts', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow());
    const { service, redis } = build(store, { 'event.max_participants': 0 });

    expect(await reasonOf(() => service.add(ORGANIZER, EVENT, guest(1)))).toBe('too_many');
    expect([...redis.counts.values()]).toEqual([1]);
  });
});

describe('contacts', () => {
  it('seals the address and the number and stores only envelopes and indexes', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow());
    const { service, vault } = build(store);

    await service.add(ORGANIZER, EVENT, {
      name: 'Ada',
      email: 'ada@example.test',
      phone: '+442079460958',
    });

    expect(vault.seal).toHaveBeenCalledWith('event_participants.email', 'ada@example.test');
    expect(vault.seal).toHaveBeenCalledWith('event_participants.phone', '+442079460958');
    const [row] = await store.participantsFor(EVENT);
    expect(row?.emailEncrypted).toBeInstanceOf(Buffer);
    expect(row?.emailIndex).toBe('e:ada@example.test');
  });

  it('opens the contacts for the organizer’s view', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow());
    const { service } = build(store);

    await service.add(ORGANIZER, EVENT, { name: 'Ada', email: 'ada@example.test' });
    const [view] = await service.list(ORGANIZER, EVENT);
    expect(view).toMatchObject({
      name: 'Ada',
      email: 'ada@example.test',
      phone: null,
      status: 'Invited',
    });
  });

  it('refuses the same address twice on one event', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow());
    const { service } = build(store);

    await service.add(ORGANIZER, EVENT, { name: 'Ada', email: 'ada@example.test' });
    expect(
      await reasonOf(() =>
        service.add(ORGANIZER, EVENT, { name: 'Ada again', email: 'ADA@example.test' }),
      ),
    ).toBe('duplicate_participant');
  });

  it('never puts the contact in the audit row', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow());
    const { service, audit } = build(store);

    await service.add(ORGANIZER, EVENT, { name: 'Ada', email: 'ada@example.test' });
    const recorded = JSON.stringify(audit.record.mock.calls);
    expect(recorded).not.toContain('ada@example.test');
    expect(recorded).toContain('"hasEmail":true');
  });
});

describe('who may manage the list', () => {
  it('answers a 404 to somebody who may not change the event', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow());
    const { service } = build(store);

    expect(await reasonOf(() => service.add(OUTSIDER, EVENT, guest(1)))).toBe('not_found');
    expect(await reasonOf(() => service.list(OUTSIDER, EVENT))).toBe('not_found');
  });

  it('refuses additions to a cancelled event', async () => {
    const store = new FakeEventStore();
    store.seed(
      eventRow({
        status: 'cancelled',
        cancelledAt: new Date(),
        cancelReason: 'x',
        publishedAt: new Date(),
      }),
    );
    expect(await reasonOf(() => build(store).service.add(ORGANIZER, EVENT, guest(1)))).toBe(
      'illegal_transition',
    );
  });

  // P45 · `CS-7`: the list is the apportionment once the invitations are out.
  it.each(['Sent', 'PartiallyAccepted', 'Confirmed', 'Cancelled', 'Expired'] as const)(
    'refuses adding or removing anybody once the event is %s',
    async (state) => {
      const store = new FakeEventStore();
      store.seed(eventRow({ status: 'published', publishedAt: new Date() }));
      const { service } = build(store);
      const added = await service.add(ORGANIZER, EVENT, guest(1));

      await store.update(EVENT, { state });
      expect(await reasonOf(() => service.add(ORGANIZER, EVENT, guest(2)))).toBe(
        'illegal_transition',
      );
      expect(await reasonOf(() => service.remove(ORGANIZER, EVENT, added.id))).toBe(
        'illegal_transition',
      );
      expect(await store.participantsFor(EVENT)).toHaveLength(1);
    },
  );

  it('re-reads the state under the lock, so a send that commits mid-add wins', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow({ status: 'published', publishedAt: new Date() }));
    const { service } = build(store);
    const count = store.countParticipantsForUpdate.bind(store);
    store.countParticipantsForUpdate = async (eventId: string) => {
      await store.update(eventId, { state: 'Sent' });
      return count(eventId);
    };

    expect(await reasonOf(() => service.add(ORGANIZER, EVENT, guest(1)))).toBe(
      'illegal_transition',
    );
    expect(await store.participantsFor(EVENT)).toEqual([]);
  });

  it('announces a change to a live event’s list, and removes a participant', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow({ status: 'published', publishedAt: new Date() }));
    const { service, events } = build(store);

    const added = await service.add(ORGANIZER, EVENT, guest(1));
    await service.remove(ORGANIZER, EVENT, added.id);

    expect(events.updated).toHaveBeenCalledWith(
      expect.objectContaining({ change: 'participants' }),
    );
    expect(await store.participantsFor(EVENT)).toEqual([]);
    expect(await reasonOf(() => service.remove(ORGANIZER, EVENT, added.id))).toBe('not_found');
  });
});

describe('a Date Event invitee (P61, date_event.require_match)', () => {
  const INVITEE = 'aaaaaaaa-0000-4000-8000-0000000000f1';
  const match = { name: 'Invitee', userId: INVITEE };

  it('is refused while the rule is on and nothing can check a match (the default until P67)', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow({ type: 'date' }));
    const { service, audit } = build(store);

    const error = await refusalOf(() => service.add(ORGANIZER, EVENT, match));
    expect(error.reason).toBe('invitee_not_eligible');
    expect(error.details).toEqual({ refusal: 'no_match_check' });
    expect(await store.participantsFor(EVENT)).toHaveLength(0);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('refuses a name with an address, which cannot be a match', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow({ type: 'date' }));
    const { service, matches } = build(store);
    matches.register({ name: 'dating', isMatch: async () => true });

    expect((await refusalOf(() => service.add(ORGANIZER, EVENT, guest(1)))).details).toEqual({
      refusal: 'not_an_account',
    });
  });

  it('asks the registered check about the organizer and the invitee, and adds a match', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow({ type: 'date' }));
    const { service, matches } = build(store);
    const isMatch = vi.fn(async () => true);
    matches.register({ name: 'dating', isMatch });

    await service.add(ORGANIZER, EVENT, match);
    expect(isMatch).toHaveBeenCalledWith(ORGANIZER, INVITEE);
    expect(await store.participantsFor(EVENT)).toHaveLength(1);
  });

  it('refuses somebody the check says is not a match', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow({ type: 'date' }));
    const { service, matches } = build(store);
    matches.register({ name: 'dating', isMatch: async () => false });

    expect((await refusalOf(() => service.add(ORGANIZER, EVENT, match))).details).toEqual({
      refusal: 'not_a_match',
    });
  });

  it('lets anybody reachable in once an administrator turns the rule off', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow({ type: 'date' }));
    const { service } = build(store, { 'date_event.require_match': false });

    await service.add(ORGANIZER, EVENT, guest(1));
    expect(await store.participantsFor(EVENT)).toHaveLength(1);
  });

  it('never asks about a Meetup Event', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow({ type: 'meetup' }));
    const { service } = build(store);

    await service.add(ORGANIZER, EVENT, guest(1));
    expect(await store.participantsFor(EVENT)).toHaveLength(1);
  });
});

const byAccount = (userId: string) => ({ name: 'Friend', userId });

describe('an invitee named by account (TASK-170, the #146 review)', () => {
  const FRIEND = 'aaaaaaaa-0000-4000-8000-0000000000f2';
  const NOT_ELIGIBLE = { reason: 'invitee_not_eligible', details: undefined };

  /** The refusal as a client sees it: the reason, the message, nothing else. */
  async function refusalSeen(run: () => Promise<unknown>) {
    const error = await refusalOf(run);
    return { reason: error.reason, message: error.message, details: error.details };
  }

  function meetup(people = fakePeople()) {
    const store = new FakeEventStore();
    store.seed(eventRow({ type: 'meetup' }));
    return { store, people, ...build(store, {}, new FakeRedis(), people) };
  }

  it('adds a live, unblocked account, and asks about the organizer and the invitee', async () => {
    const { service, store, people } = meetup();

    await service.add(ORGANIZER, EVENT, byAccount(FRIEND));
    expect(people.accounts.isActive).toHaveBeenCalledWith(FRIEND);
    expect(people.graph.isBlockedEitherWay).toHaveBeenCalledWith(ORGANIZER, FRIEND);
    expect((await store.participantsFor(EVENT)).map((row) => row.userId)).toEqual([FRIEND]);
  });

  it('refuses somebody the organizer has blocked', async () => {
    const { service, store, people, audit } = meetup();
    people.blocks.push([ORGANIZER, FRIEND]);

    expect(await refusalSeen(() => service.add(ORGANIZER, EVENT, byAccount(FRIEND)))).toMatchObject(
      NOT_ELIGIBLE,
    );
    expect(await store.participantsFor(EVENT)).toHaveLength(0);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('refuses somebody who has blocked the organizer, with the very same refusal', async () => {
    const one = meetup();
    one.people.blocks.push([ORGANIZER, FRIEND]);
    const other = meetup();
    other.people.blocks.push([FRIEND, ORGANIZER]);

    const blocking = await refusalSeen(() => one.service.add(ORGANIZER, EVENT, byAccount(FRIEND)));
    const blockedBy = await refusalSeen(() =>
      other.service.add(ORGANIZER, EVENT, byAccount(FRIEND)),
    );
    expect(blockedBy).toEqual(blocking);
    expect(await other.store.participantsFor(EVENT)).toHaveLength(0);
  });

  it('refuses when the blocks cannot be read (fail closed)', async () => {
    const { service, store, people } = meetup();
    people.graph.isBlockedEitherWay.mockRejectedValueOnce(new Error('postgres unavailable'));

    expect(await refusalSeen(() => service.add(ORGANIZER, EVENT, byAccount(FRIEND)))).toMatchObject(
      NOT_ELIGIBLE,
    );
    expect(await store.participantsFor(EVENT)).toHaveLength(0);
  });

  it('refuses every add by account in a process with no social graph', async () => {
    const store = new FakeEventStore();
    store.seed(eventRow({ type: 'meetup' }));
    const { service } = build(store, {}, new FakeRedis(), {
      accounts: { isActive: async () => true },
    });

    expect(await refusalSeen(() => service.add(ORGANIZER, EVENT, byAccount(FRIEND)))).toMatchObject(
      NOT_ELIGIBLE,
    );
    // A name with an address needs no graph.
    await service.add(ORGANIZER, EVENT, guest(1));
    expect(await store.participantsFor(EVENT)).toHaveLength(1);
  });

  it('refuses an account that does not exist or is not active, with the same refusal', async () => {
    const blocked = meetup();
    blocked.people.blocks.push([FRIEND, ORGANIZER]);
    const reference = await refusalSeen(() =>
      blocked.service.add(ORGANIZER, EVENT, byAccount(FRIEND)),
    );

    const { service, store, people } = meetup();
    people.inactive.add(FRIEND);
    expect(await refusalSeen(() => service.add(ORGANIZER, EVENT, byAccount(FRIEND)))).toEqual(
      reference,
    );
    expect(await store.participantsFor(EVENT)).toHaveLength(0);
  });

  it('refuses when the account cannot be looked up (fail closed)', async () => {
    const { service, store, people } = meetup();
    people.accounts.isActive.mockRejectedValueOnce(new Error('postgres unavailable'));

    expect(await refusalSeen(() => service.add(ORGANIZER, EVENT, byAccount(FRIEND)))).toMatchObject(
      NOT_ELIGIBLE,
    );
    expect(await store.participantsFor(EVENT)).toHaveLength(0);
  });

  it('refuses the organizer’s own account', async () => {
    const { service, store, people } = meetup();

    expect(
      await refusalSeen(() => service.add(ORGANIZER, EVENT, byAccount(ORGANIZER))),
    ).toMatchObject(NOT_ELIGIBLE);
    expect(people.accounts.isActive).not.toHaveBeenCalled();
    expect(await store.participantsFor(EVENT)).toHaveLength(0);
  });

  it('still counts a refused add against the daily throttle', async () => {
    const { service, people, redis } = meetup();
    people.blocks.push([FRIEND, ORGANIZER]);

    await refusalOf(() => service.add(ORGANIZER, EVENT, byAccount(FRIEND)));
    expect([...redis.counts.values()]).toEqual([1]);
  });
});
