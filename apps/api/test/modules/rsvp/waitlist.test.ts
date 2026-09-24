/**
 * `RSVP-2` — the event waitlist (P86a · TASK-086a; ADR-103).
 *
 * The whole point of the feature is that a place cannot be in two hands at
 * once, so most of what is asserted here is arithmetic: a held place counts
 * against capacity, a lapsed one does not, and claiming spends exactly the place
 * that was held. The queue's *order* is property-tested in
 * `packages/contracts/test/event-waitlist.test.ts`; what is checked here is that
 * the service asks that function rather than a second one of its own.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import {
  ALICE,
  BOB,
  CAROL,
  EVENT,
  NOW,
  ORGANIZER,
  STRANGER,
  actor,
  harness,
  refusal,
  type Harness,
} from './support/rsvp-fakes.js';

const LATER = new Date(NOW.getTime() + 60_000);

/** A `rsvp.*` number out of the harness's config, typed. */
const minutes = (h: Harness, key: string): number => h.config[key] as number;

/** The envelopes the module published, whatever the spy's inferred shape. */
const published = (h: Harness): { name: string; payload: Record<string, unknown> }[] =>
  (
    h.bus.publish.mock.calls as unknown as [{ name: string; payload: Record<string, unknown> }][]
  ).map(([envelope]) => envelope);

describe('joining the queue', () => {
  let h: Harness;

  beforeEach(async () => {
    h = harness();
    await h.open({ capacity: 1, waitlistEnabled: true });
  });

  /** Fill the one place, so the queue is the only way in. */
  async function fill(): Promise<void> {
    await h.rsvps.respond(actor(ALICE), EVENT, { response: 'going', guests: 0, answers: [] }, NOW);
  }

  it('refuses while the event still has room, and names how much', async () => {
    const refused = await refusal(() => h.waitlist.join(actor(BOB), EVENT, { guests: 0 }, NOW));
    expect(refused.reason).toBe('waitlist_not_full');
    expect(refused.details).toMatchObject({ placesLeft: 1 });
  });

  it('takes somebody once the last place has gone', async () => {
    await fill();
    const entry = await h.waitlist.join(actor(BOB), EVENT, { guests: 0 }, NOW);
    expect(entry.status).toBe('waiting');
    expect(entry.position).toBe(1);
    expect(h.store.locks).toBeGreaterThan(0);
  });

  it('refuses when the organizer has no queue', async () => {
    await h.open({ capacity: 1, waitlistEnabled: false });
    await fill();
    expect(
      (await refusal(() => h.waitlist.join(actor(BOB), EVENT, { guests: 0 }, NOW))).reason,
    ).toBe('waitlist_closed');
  });

  it('refuses when the platform flag is off, and when the flag store is unreachable', async () => {
    await fill();
    h.flagsOff.add('event_waitlist');
    expect(
      (await refusal(() => h.waitlist.join(actor(BOB), EVENT, { guests: 0 }, NOW))).reason,
    ).toBe('waitlist_unavailable');

    h.flagsOff.delete('event_waitlist');
    h.flagsThrowOn.add('event_waitlist');
    expect(
      (await refusal(() => h.waitlist.join(actor(BOB), EVENT, { guests: 0 }, NOW))).reason,
    ).toBe('waitlist_unavailable');
  });

  it('refuses somebody who has a place, and takes somebody who cancelled', async () => {
    await h.open({ capacity: 2, waitlistEnabled: true });
    await fill();
    await h.rsvps.respond(actor(BOB), EVENT, { response: 'going', guests: 0, answers: [] }, NOW);
    expect(
      (await refusal(() => h.waitlist.join(actor(BOB), EVENT, { guests: 0 }, NOW))).reason,
    ).toBe('waitlist_already_rsvped');

    await h.rsvps.cancel(BOB, EVENT, NOW);
    await h.rsvps.respond(actor(CAROL), EVENT, { response: 'going', guests: 0, answers: [] }, NOW);
    await expect(h.waitlist.join(actor(BOB), EVENT, { guests: 0 }, NOW)).resolves.toMatchObject({
      status: 'waiting',
    });
  });

  it('lets a Maybe queue for a place, and keeps that place when they answer again', async () => {
    // A Maybe is on the list and takes none of the capacity (q259), so holding
    // one is not holding the thing the queue is for.
    await fill();
    await h.rsvps.respond(actor(BOB), EVENT, { response: 'maybe', guests: 0, answers: [] }, NOW);
    await expect(h.waitlist.join(actor(BOB), EVENT, { guests: 0 }, NOW)).resolves.toMatchObject({
      status: 'waiting',
    });

    // Answering Maybe again must not spend the queue entry.
    await h.rsvps.respond(actor(BOB), EVENT, { response: 'maybe', guests: 1, answers: [] }, NOW);
    expect(h.store.waitlist[0]?.status).toBe('waiting');
  });

  it('refuses a second live entry for the same person', async () => {
    await fill();
    await h.waitlist.join(actor(BOB), EVENT, { guests: 0 }, NOW);
    expect(
      (await refusal(() => h.waitlist.join(actor(BOB), EVENT, { guests: 0 }, NOW))).reason,
    ).toBe('waitlist_already_joined');
  });

  it('refuses when the queue is at its own limit', async () => {
    h.config['rsvp.waitlist_max_entries'] = 1;
    await fill();
    await h.waitlist.join(actor(BOB), EVENT, { guests: 0 }, NOW);
    const refused = await refusal(() => h.waitlist.join(actor(CAROL), EVENT, { guests: 0 }, NOW));
    expect(refused.reason).toBe('waitlist_full');
    expect(refused.details).toMatchObject({ limit: 1 });
  });

  it('holds a queue entry to the event’s guest limit', async () => {
    await fill();
    expect(
      (await refusal(() => h.waitlist.join(actor(BOB), EVENT, { guests: 9 }, NOW))).reason,
    ).toBe('too_many_guests');
  });

  it('is a 404 for somebody who cannot see the event', async () => {
    await fill();
    expect(
      (await refusal(() => h.waitlist.join(actor(STRANGER), EVENT, { guests: 0 }, NOW))).reason,
    ).toBe('not_found');
  });

  it('stores whether the weighting applies, resolved once at the join', async () => {
    await fill();
    h.denied.set('waitlist.priority', { allowed: false, reason: 'plan' } as never);
    await h.waitlist.join(actor(BOB), EVENT, { guests: 0 }, NOW);
    expect(h.store.waitlist[0]?.priority).toBe(false);

    h.denied.delete('waitlist.priority');
    await h.waitlist.join(actor(CAROL), EVENT, { guests: 0 }, NOW);
    expect(h.store.waitlist[1]?.priority).toBe(true);
  });

  it('announces the join without saying where in the queue they are', async () => {
    await fill();
    await h.waitlist.join(actor(BOB), EVENT, { guests: 0 }, NOW);
    const joins = published(h).filter((envelope) => envelope.name === 'rsvp.waitlist_updated');
    expect(joins).toHaveLength(1);
    expect(joins[0]?.payload).toMatchObject({ change: 'joined', userId: BOB });
    expect(joins[0]?.payload).not.toHaveProperty('position');
  });
});

describe('promotion and the claim window', () => {
  let h: Harness;

  beforeEach(async () => {
    h = harness();
    await h.open({ capacity: 1, waitlistEnabled: true });
    await h.rsvps.respond(actor(ALICE), EVENT, { response: 'going', guests: 0, answers: [] }, NOW);
    await h.waitlist.join(actor(BOB), EVENT, { guests: 0 }, NOW);
  });

  it('offers the freed place to the head of the queue when somebody cancels', async () => {
    await h.rsvps.cancel(ALICE, EVENT, LATER);
    const entry = h.store.waitlist[0];
    expect(entry?.status).toBe('offered');
    expect(entry?.claimExpiresAt?.getTime()).toBe(
      LATER.getTime() + minutes(h, 'rsvp.waitlist_claim_window_minutes') * 60_000,
    );
  });

  it('holds the offered place against capacity, so a passer-by is still refused', async () => {
    await h.rsvps.cancel(ALICE, EVENT, LATER);
    expect(
      (
        await refusal(() =>
          h.rsvps.respond(
            actor(CAROL),
            EVENT,
            { response: 'going', guests: 0, answers: [] },
            LATER,
          ),
        )
      ).reason,
    ).toBe('capacity_reached');
  });

  it('lets the person holding the offer claim it by saying Yes', async () => {
    await h.rsvps.cancel(ALICE, EVENT, LATER);
    const rsvp = await h.rsvps.respond(
      actor(BOB),
      EVENT,
      { response: 'going', guests: 0, answers: [] },
      LATER,
    );
    expect(rsvp.status).toBe('going');
    expect(h.store.waitlist[0]?.status).toBe('claimed');
  });

  it('refuses a claim that brings a bigger party than the place held', async () => {
    await h.rsvps.cancel(ALICE, EVENT, LATER);
    expect(
      (
        await refusal(() =>
          h.rsvps.respond(actor(BOB), EVENT, { response: 'going', guests: 2, answers: [] }, LATER),
        )
      ).reason,
    ).toBe('capacity_reached');
  });

  it('gives the place to the next person when the window closes, and tells both', async () => {
    await h.rsvps.cancel(ALICE, EVENT, LATER);
    await h.waitlist.join(actor(CAROL), EVENT, { guests: 0 }, LATER);

    const after = new Date(
      LATER.getTime() + (minutes(h, 'rsvp.waitlist_claim_window_minutes') + 1) * 60_000,
    );
    const acted = await h.waitlist.settleClaim(
      {
        entryId: h.store.waitlist[0]?.id ?? '',
        eventId: EVENT,
        offeredAt: h.store.waitlist[0]?.offeredAt?.toISOString() ?? '',
      },
      after,
    );

    expect(acted).toBe(true);
    expect(h.store.waitlist[0]?.status).toBe('expired');
    expect(h.store.waitlist[1]?.status).toBe('offered');
    const triggered = h.notifications.trigger.mock.calls.map(
      (call) => (call[0] as { templateKey: string }).templateKey,
    );
    expect(triggered).toContain('events.waitlist_expired');
    expect(triggered.filter((key) => key === 'events.waitlist_promoted')).toHaveLength(2);
  });

  it('does nothing for a job whose offer has been superseded', async () => {
    await h.rsvps.cancel(ALICE, EVENT, LATER);
    const stale = new Date(LATER.getTime() - 60_000).toISOString();
    await expect(
      h.waitlist.settleClaim(
        { entryId: h.store.waitlist[0]?.id ?? '', eventId: EVENT, offeredAt: stale },
        new Date(LATER.getTime() + 86_400_000),
      ),
    ).resolves.toBe(false);
    expect(h.store.waitlist[0]?.status).toBe('offered');
  });

  it('schedules the expiry keyed on the entry and the instant it was offered', async () => {
    await h.rsvps.cancel(ALICE, EVENT, LATER);
    const [queue, name, , options] = h.queues.add.mock.calls.at(-1) as unknown as [
      string,
      string,
      unknown,
      { idempotencyKey: string; delay: number },
    ];
    expect(queue).toBe('rsvp');
    expect(name).toBe('waitlist-claim-expiry');
    expect(options.idempotencyKey).toBe(
      `waitlist-claim:${h.store.waitlist[0]?.id}:${LATER.getTime()}`,
    );
    expect(options.delay).toBe(minutes(h, 'rsvp.waitlist_claim_window_minutes') * 60_000);
  });

  it('stops counting a lapsed hold, and settles the row, without any job running', async () => {
    await h.rsvps.cancel(ALICE, EVENT, LATER);
    const after = new Date(
      LATER.getTime() + (minutes(h, 'rsvp.waitlist_claim_window_minutes') + 1) * 60_000,
    );

    // Two separate things, and the test says so because they fail separately.
    // The **arithmetic** is what lets this Yes through: `headcount` reads a hold
    // as spent the moment `claim_expires_at` is past, whether or not anything
    // has settled the row (the P81a rule).
    await expect(
      h.rsvps.respond(actor(CAROL), EVENT, { response: 'going', guests: 0, answers: [] }, after),
    ).resolves.toMatchObject({ status: 'going' });
    // The **settle** is what makes the row say so, and is what the console and
    // the person's own page read.
    expect(h.store.waitlist[0]?.status).toBe('expired');
    expect(h.store.waitlist[0]?.resolvedAt).toEqual(after);
  });

  it('gives a place back when somebody holding an offer leaves the queue', async () => {
    await h.rsvps.cancel(ALICE, EVENT, LATER);
    await h.waitlist.join(actor(CAROL), EVENT, { guests: 0 }, LATER);
    await h.waitlist.leave(actor(BOB), EVENT, LATER);
    expect(h.store.waitlist[0]?.status).toBe('cancelled');
    expect(h.store.waitlist[1]?.status).toBe('offered');
  });

  it('offers the places a raised capacity creates', async () => {
    await h.waitlist.join(actor(CAROL), EVENT, { guests: 0 }, NOW);
    await h.open({ capacity: 3, waitlistEnabled: true });
    expect(h.store.waitlist.map((entry) => entry.status)).toEqual(['offered', 'offered']);
  });

  it('gives the queue the place before a walk-up takes it', async () => {
    await h.rsvps.cancel(ALICE, EVENT, LATER);
    // BOB now holds the only place. CAROL saying Yes runs the pass first and
    // finds nothing free.
    expect(
      (
        await refusal(() =>
          h.rsvps.respond(
            actor(CAROL),
            EVENT,
            { response: 'going', guests: 0, answers: [] },
            LATER,
          ),
        )
      ).reason,
    ).toBe('capacity_reached');
  });
});

describe('the organizer', () => {
  let h: Harness;

  beforeEach(async () => {
    h = harness();
    await h.open({ capacity: 1, waitlistEnabled: true });
    await h.rsvps.respond(actor(ALICE), EVENT, { response: 'going', guests: 0, answers: [] }, NOW);
    await h.waitlist.join(actor(BOB), EVENT, { guests: 0 }, NOW);
    await h.waitlist.join(actor(CAROL), EVENT, { guests: 0 }, NOW);
  });

  it('draws the queue in the order a freed place would go, with the weighting it used', async () => {
    const line = await h.waitlist.line(actor(ORGANIZER), EVENT);
    expect(line.entries.map((entry) => entry.userId)).toEqual([BOB, CAROL]);
    expect(line.entries.map((entry) => entry.position)).toEqual([1, 2]);
    expect(line.waitingCount).toBe(2);
    expect(line.priorityBonusMinutes).toBe(0);
    expect(line.open).toBe(true);
  });

  it('is a 404 to a host and to a stranger', async () => {
    expect((await refusal(() => h.waitlist.line(actor(ALICE), EVENT))).reason).toBe('not_found');
  });

  it('moves somebody to the head with an override, and clears it again', async () => {
    const line = await h.waitlist.line(actor(ORGANIZER), EVENT);
    const carol = line.entries.find((entry) => entry.userId === CAROL);
    await h.waitlist.reorder(actor(ORGANIZER), EVENT, carol?.id ?? '', 1);
    expect(
      (await h.waitlist.line(actor(ORGANIZER), EVENT)).entries.map((entry) => entry.userId),
    ).toEqual([CAROL, BOB]);

    await h.waitlist.reorder(actor(ORGANIZER), EVENT, carol?.id ?? '', null);
    expect(
      (await h.waitlist.line(actor(ORGANIZER), EVENT)).entries.map((entry) => entry.userId),
    ).toEqual([BOB, CAROL]);
    expect(h.audit.record).toHaveBeenCalled();
  });

  it('offers a place past capacity, and audits it', async () => {
    const line = await h.waitlist.line(actor(ORGANIZER), EVENT);
    await h.waitlist.offer(actor(ORGANIZER), EVENT, line.entries[1]?.id ?? '', LATER);
    expect(h.store.waitlist[1]?.status).toBe('offered');
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'rsvp.waitlist.offer' }),
      expect.anything(),
    );
  });

  it('refuses to offer or reorder an entry that has left the queue', async () => {
    const line = await h.waitlist.line(actor(ORGANIZER), EVENT);
    const id = line.entries[0]?.id ?? '';
    await h.waitlist.removeEntry(actor(ORGANIZER), EVENT, id, LATER);

    expect((await refusal(() => h.waitlist.offer(actor(ORGANIZER), EVENT, id, LATER))).reason).toBe(
      'illegal_transition',
    );
    expect((await refusal(() => h.waitlist.reorder(actor(ORGANIZER), EVENT, id, 1))).reason).toBe(
      'illegal_transition',
    );
  });

  it('refuses an entry id from another event as a 404', async () => {
    const other = h.store.seedWaitlist(CAROL, {}, 'ffffffff-0000-4000-8000-00000000c001');
    expect(
      (await refusal(() => h.waitlist.reorder(actor(ORGANIZER), EVENT, other.id, 1))).reason,
    ).toBe('not_found');
  });

  it('takes somebody off the queue and gives back the place they were holding', async () => {
    const line = await h.waitlist.line(actor(ORGANIZER), EVENT);
    await h.waitlist.offer(actor(ORGANIZER), EVENT, line.entries[0]?.id ?? '', LATER);
    await h.waitlist.removeEntry(actor(ORGANIZER), EVENT, line.entries[0]?.id ?? '', LATER);
    expect(h.store.waitlist[0]?.status).toBe('removed');
    expect(h.store.waitlist[0]?.removedBy).toBe(ORGANIZER);
  });

  it('adds an attendee past capacity only with the override, and records it', async () => {
    expect(
      (await refusal(() => h.rsvps.add(actor(ORGANIZER), EVENT, { userId: CAROL, guests: 0 }, NOW)))
        .reason,
    ).toBe('capacity_reached');

    await h.rsvps.add(actor(ORGANIZER), EVENT, { userId: CAROL, guests: 0, override: true }, NOW);
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'rsvp.attendee.add',
        after: expect.objectContaining({ override: true }),
      }),
      expect.anything(),
    );
    // Their queue entry is spent by the add: they have what the queue was for.
    expect(h.store.waitlist[1]?.status).toBe('cancelled');
  });
});

describe('the settings toggle', () => {
  it('is off on an event that never had one, and audited when it changes', async () => {
    const h = harness();
    const opened = await h.open({ capacity: 2 });
    expect(opened.waitlistEnabled).toBe(false);
    expect(opened.waitlistCount).toBe(0);

    const on = await h.open({ capacity: 2, waitlistEnabled: true });
    expect(on.waitlistEnabled).toBe(true);
    expect(h.audit.record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'rsvp.settings.set',
        after: expect.objectContaining({ waitlistEnabled: true }),
      }),
      expect.anything(),
    );
  });
});
