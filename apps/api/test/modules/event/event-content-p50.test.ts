/* oxlint-disable no-await-in-loop -- each step is a write the next assertion reads, in order. */
/**
 * P50 · `EVT-9` — the review composer behind `event_reviews`, the attendee
 * album, and the event chat, over the real `EventAccess`, `EventAttendees`,
 * `EventReviewEligibility`, the event's registrations and `EventChats`.
 *
 * The acceptance criterion **flag off hides the review composer** is the first
 * block: with `event_reviews` off the page answers `{ shown: false, reason:
 * 'disabled' }` for a viewer who would otherwise be offered it, and
 * `mayReview` — what `POST /reviews/event/:id` asks — refuses with the same
 * reason. Everything else in the table below is the same decision's other rows.
 */

import { describe, expect, it, vi } from 'vitest';

import { EventAccess } from '../../../src/modules/event/access/event-access.service.js';
import { MeetupMediaGateRegistry } from '../../../src/modules/event/access/meetup-media-gate.registry.js';
import { EventAttendees } from '../../../src/modules/event/attendees/event-attendees.service.js';
import { EventAttendanceRegistry } from '../../../src/modules/event/calendar/event-attendance.registry.js';
import { EventChats } from '../../../src/modules/event/chat/event-chat.service.js';
import { RsvpChatListener } from '../../../src/modules/event/chat/rsvp-chat.listener.js';
import { EventContentSummaries } from '../../../src/modules/event/content/event-content-summary.service.js';
import { EventReviewEligibility } from '../../../src/modules/event/content/event-review-eligibility.service.js';
import { EventRejectedError } from '../../../src/modules/event/event-errors.js';
import {
  EventMediaOwnerContributor,
  EventSubjectContributor,
} from '../../../src/modules/event/registrations/event-registrations.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { MediaOwnerRegistry } from '../../../src/modules/content/media/owners/media-owner.registry.js';
import { catalogueConfig, FakeCommentStore } from './support/comment-fakes.js';
import { eventRow, FakeEventStore, MEMBER, ORGANIZER, OUTSIDER } from './support/event-fakes.js';

const ATTENDEE = 'aaaaaaaa-0000-4000-8000-0000000000c1';
const HOST = 'aaaaaaaa-0000-4000-8000-0000000000c2';
const HOUR = 3_600_000;
const as = (id: string): Principal => ({ id, userType: 'consumer' }) as Principal;

function build(
  options: {
    event?: Parameters<typeof eventRow>[0];
    flagOn?: boolean;
    config?: Record<string, unknown>;
    rsvped?: readonly string[];
  } = {},
) {
  const store = new FakeEventStore();
  const event = store.seed(
    eventRow({
      status: 'published',
      publishedAt: new Date(),
      startsAt: new Date(Date.now() - 3 * HOUR),
      ...options.event,
    }),
  );
  store.hostRows.set(event.id, [
    {
      id: 'h1',
      eventId: event.id,
      userId: HOST,
      name: 'Hal',
      role: 'host',
      position: 0,
      createdAt: new Date(),
    },
  ] as never);
  store.participantRows.set(event.id, [
    { id: 'p1', eventId: event.id, userId: MEMBER, status: 'Accepted' },
    { id: 'p2', eventId: event.id, userId: OUTSIDER, status: 'Invited' },
  ] as never);
  const access = new EventAccess(
    store as never,
    { can: vi.fn(async () => false) } as never,
    {
      contextFor: vi.fn(),
      contextsFor: vi.fn(),
      activeMemberIds: vi.fn(),
      isActiveMember: vi.fn(),
    } as never,
    {} as never,
    { isAccepted: async () => false, isLive: async () => false } as never,
    { isOn: async () => false } as never,
  );
  const registry = new EventAttendanceRegistry();
  registry.register({
    name: 'rsvp',
    eventIdsFor: async (userId) =>
      (options.rsvped ?? [ATTENDEE]).includes(userId) ? [event.id] : [],
  });
  const attendees = new EventAttendees(access, store as never, registry);
  const flags = { isOn: vi.fn(async () => options.flagOn ?? true) };
  const config = catalogueConfig(options.config);
  const contexts = { forLocation: vi.fn(async () => ({ region: 'DE' })) };
  const eligibility = new EventReviewEligibility(
    flags as never,
    config as never,
    contexts as never,
    access,
    attendees,
  );
  return { store, event, access, attendees, flags, config, contexts, eligibility };
}

describe('the review composer (P50 acceptance: flag off hides the review composer)', () => {
  it('hides the composer and refuses the review while event_reviews is off', async () => {
    const off = build({ flagOn: false });
    expect(await off.eligibility.composerFor(as(ATTENDEE), off.event)).toEqual({
      shown: false,
      reason: 'disabled',
    });

    const subject = new EventSubjectContributor(
      { register: vi.fn() } as never,
      off.access,
      off.store as never,
      off.eligibility,
    );
    expect(await subject.mayReview(as(ATTENDEE), off.event.id)).toEqual({
      allowed: false,
      reason: 'disabled',
    });
    expect(off.flags.isOn).toHaveBeenCalledWith('event_reviews', {
      userId: ATTENDEE,
      userType: 'consumer',
      country: 'DE',
    });
  });

  it('shows it to an attendee of an event that has started once the flag is on', async () => {
    const on = build({ flagOn: true });
    expect(await on.eligibility.composerFor(as(ATTENDEE), on.event)).toEqual({
      shown: true,
      reason: null,
    });
    expect(await on.eligibility.composerFor(as(MEMBER), on.event)).toEqual({
      shown: true,
      reason: null,
    });
  });

  it.each([
    ['signed_out', null, {}],
    ['not_published', ATTENDEE, { status: 'draft' as const }],
    ['owner', ORGANIZER, {}],
    ['not_started', ATTENDEE, { startsAt: new Date(Date.now() + 2 * HOUR) }],
    ['not_attended', OUTSIDER, {}],
  ])('hides it with reason %s', async (reason, viewer, event) => {
    const { eligibility, event: row } = build({ event });
    expect(await eligibility.composerFor(viewer === null ? null : as(viewer), row)).toEqual({
      shown: false,
      reason,
    });
  });

  it('lets anybody who can see the event review it when attendance is not required', async () => {
    const { eligibility, event } = build({ config: { 'event.review_requires_attendance': false } });
    expect(await eligibility.composerFor(as(OUTSIDER), event)).toEqual({
      shown: true,
      reason: null,
    });
  });

  it('summarises the album and the composer for the event page', async () => {
    const { eligibility, event } = build({ flagOn: false });
    const media = {
      countFor: vi.fn(async (_type: string, _id: string, kind: string) =>
        kind === 'image' ? 3 : 1,
      ),
    };
    const owners = { canContribute: vi.fn(async () => true) };
    const summaries = new EventContentSummaries(media as never, owners as never, eligibility);

    expect(await summaries.summaryFor(as(ATTENDEE), event)).toEqual({
      album: { photoCount: 4, canContribute: true },
      reviewComposer: { shown: false, reason: 'disabled' },
    });
    expect((await summaries.summaryFor(null, event)).album.canContribute).toBe(false);
    expect(owners.canContribute).toHaveBeenCalledTimes(1);
  });
});

describe('the attendee album (EVT-9 photos)', () => {
  function album(
    options: Parameters<typeof build>[0] = {},
    verdicts?: Readonly<Record<string, 'abstain' | 'allow' | 'deny'>>,
  ) {
    const built = build(options);
    const registry = new MediaOwnerRegistry();
    const gates = new MeetupMediaGateRegistry();
    if (verdicts !== undefined) {
      gates.register({ decide: async (userId) => verdicts[userId] ?? 'deny' });
    }
    const contributor = new EventMediaOwnerContributor(
      registry,
      built.access,
      built.store as never,
      built.attendees,
      gates,
    );
    contributor.onModuleInit();
    return { ...built, registry };
  }

  it('takes photos from attendees, hosts and the organizer, and nobody else', async () => {
    const { registry, event } = album();
    for (const id of [ATTENDEE, MEMBER, HOST, ORGANIZER]) {
      expect(await registry.canContribute('event', event.id, as(id))).toBe(true);
    }
    expect(await registry.canContribute('event', event.id, as(OUTSIDER))).toBe(false);
    // Only the organizer manages the whole album.
    expect(await registry.canManage('event', event.id, as(ATTENDEE))).toBe(false);
    expect(await registry.canManage('event', event.id, as(ORGANIZER))).toBe(true);
  });

  it('takes no attendee photos on a draft, and none while the RSVP source is down', async () => {
    const draft = album({ event: { status: 'draft' } });
    expect(await draft.registry.canContribute('event', draft.event.id, as(ATTENDEE))).toBe(false);

    const broken = build();
    const registry = new EventAttendanceRegistry();
    registry.register({
      name: 'rsvp',
      eventIdsFor: async () => {
        throw new Error('rsvp store down');
      },
    });
    const owners = new MediaOwnerRegistry();
    new EventMediaOwnerContributor(
      owners,
      broken.access,
      broken.store as never,
      new EventAttendees(broken.access, broken.store as never, registry),
    ).onModuleInit();
    expect(await owners.canContribute('event', broken.event.id, as(ATTENDEE))).toBe(false);
  });
});

async function rejection(promise: Promise<unknown>): Promise<EventRejectedError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof EventRejectedError) return error;
    throw error;
  }
  throw new Error('expected a rejection');
}

describe('the event chat (EVT-9, SOC-4)', () => {
  function chat(options: Parameters<typeof build>[0] & { withoutSocial?: boolean } = {}) {
    const built = build(options);
    const store = new FakeCommentStore();
    const port = {
      join: vi.fn(async () => ({
        conversationId: 'c0000000-0000-4000-8000-000000000001',
        created: true,
      })),
      remove: vi.fn(async () => undefined),
      deleteFor: vi.fn(async () => true),
    };
    const chats = new EventChats(
      built.access,
      built.attendees,
      built.store as never,
      store as never,
      built.config as never,
      built.contexts as never,
      options.withoutSocial === true ? undefined : port,
    );
    return { ...built, chats, port, commentStore: store };
  }

  it('lets an attendee join and records which conversation it is', async () => {
    const { chats, port, event, commentStore } = chat();
    expect(await chats.join(as(ATTENDEE), event.id)).toEqual({
      conversationId: 'c0000000-0000-4000-8000-000000000001',
      created: true,
    });
    expect(port.join).toHaveBeenCalledWith({
      eventId: event.id,
      title: event.title,
      userId: ATTENDEE,
    });
    expect(commentStore.chats.get(event.id)?.conversationId).toBe(
      'c0000000-0000-4000-8000-000000000001',
    );
  });

  it('refuses somebody who is not attending, a non-published event, and a disabled chat', async () => {
    const open = chat();
    expect((await rejection(open.chats.join(as(OUTSIDER), open.event.id))).reason).toBe(
      'not_permitted',
    );

    const cancelled = chat({ event: { status: 'cancelled' } });
    expect((await rejection(cancelled.chats.join(as(ORGANIZER), cancelled.event.id))).reason).toBe(
      'illegal_transition',
    );

    const off = chat({ config: { 'event.chat_enabled': false } });
    expect((await rejection(off.chats.join(as(ATTENDEE), off.event.id))).reason).toBe(
      'not_permitted',
    );
    expect(off.port.join).not.toHaveBeenCalled();
  });

  it('takes somebody out when their RSVP is withdrawn, unless they still attend another way', async () => {
    const withdrawn = chat({ rsvped: [] });
    await withdrawn.commentStore.recordChat(withdrawn.event.id, 'conv');
    const listener = new RsvpChatListener(withdrawn.chats);

    await listener.handle({
      payload: { eventId: withdrawn.event.id, userId: ATTENDEE, status: 'not_going' },
    } as never);
    await listener.handle({
      payload: { eventId: withdrawn.event.id, userId: HOST, status: 'removed' },
    } as never);
    await listener.handle({
      payload: { eventId: withdrawn.event.id, userId: MEMBER, status: 'going' },
    } as never);

    expect(withdrawn.port.remove).toHaveBeenCalledTimes(1);
    expect(withdrawn.port.remove).toHaveBeenCalledWith(withdrawn.event.id, ATTENDEE);
  });

  it('does nothing for an event that never had a chat, or in a process without social', async () => {
    const none = chat({ rsvped: [] });
    expect(await none.chats.leaveIfNotAttending(none.event.id, ATTENDEE)).toBe(false);
    expect(none.port.remove).not.toHaveBeenCalled();

    const indexer = chat({ withoutSocial: true });
    expect(await indexer.chats.deleteFor(indexer.event.id)).toBe(false);
    expect((await rejection(indexer.chats.join(as(ATTENDEE), indexer.event.id))).reason).toBe(
      'not_permitted',
    );
  });
});

describe('a Meetup’s album answers for itself (TASK-175 · EVT-16, q1283)', () => {
  function meetupAlbum(verdicts?: Readonly<Record<string, 'abstain' | 'allow' | 'deny'>>) {
    const built = build();
    const registry = new MediaOwnerRegistry();
    const gates = new MeetupMediaGateRegistry();
    if (verdicts !== undefined) {
      gates.register({ decide: async (userId) => verdicts[userId] ?? 'deny' });
    }
    new EventMediaOwnerContributor(
      registry,
      built.access,
      built.store as never,
      built.attendees,
      gates,
    ).onModuleInit();
    return { registry, event: built.event };
  }

  it('lets a guest the Meetup allows add photos, whatever the attendee rule says', async () => {
    const { registry, event } = meetupAlbum({ [OUTSIDER]: 'allow', [ATTENDEE]: 'deny' });
    expect(await registry.canContribute('event', event.id, as(OUTSIDER))).toBe(true);
    expect(await registry.canContribute('event', event.id, as(ATTENDEE))).toBe(false);
  });

  it('keeps the hosts and the organizer able to, when the guests may not', async () => {
    const { registry, event } = meetupAlbum({ [HOST]: 'deny', [ORGANIZER]: 'deny' });
    expect(await registry.canContribute('event', event.id, as(HOST))).toBe(true);
    expect(await registry.canContribute('event', event.id, as(ORGANIZER))).toBe(true);
  });

  it('falls back to the attendee rule when the gate abstains, or none is registered', async () => {
    const abstaining = meetupAlbum({ [ATTENDEE]: 'abstain', [OUTSIDER]: 'abstain' });
    expect(
      await abstaining.registry.canContribute('event', abstaining.event.id, as(ATTENDEE)),
    ).toBe(true);
    expect(
      await abstaining.registry.canContribute('event', abstaining.event.id, as(OUTSIDER)),
    ).toBe(false);
    const none = meetupAlbum();
    expect(await none.registry.canContribute('event', none.event.id, as(ATTENDEE))).toBe(true);
  });

  it('refuses when the gate throws (fails closed)', async () => {
    const gates = new MeetupMediaGateRegistry();
    gates.register({
      decide: async () => {
        throw new Error('rsvp store down');
      },
    });
    expect(await gates.decide(OUTSIDER, 'e')).toBe('deny');
  });
});
