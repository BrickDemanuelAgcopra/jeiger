/**
 * Online and hybrid events — P49's second acceptance criterion, **the meeting link
 * is hidden until RSVP** (`EVT-8`), and the rules an online bundle obeys.
 *
 * `EventOnlineAccess` is built over the real `EventAccess` and the real
 * `EventAttendanceRegistry` with a fake store, so the matrix below is the one the
 * event page, the `.ics` export and the Google Calendar copy all read:
 *
 * | viewer | hidden | not hidden |
 * |---|---|---|
 * | anonymous, outsider, Invited participant, Maybe-less account | withheld | shown |
 * | Yes/Maybe RSVP (registry), Accepted participant | shown | shown |
 * | organizer / group editor / host | shown | shown |
 *
 * plus `always_hidden` overriding an organizer who chose to show it, a failing
 * RSVP source withholding rather than revealing, and an in-person event carrying
 * no online half at all. What `EventService` stores and refuses is pinned in
 * `event-lifecycle.test.ts` ("P49: online fields and series links").
 */

import { ONLINE_PROVIDER_DEFAULTS } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import { EventAccess } from '../../../src/modules/event/access/event-access.service.js';
import { EventAttendees } from '../../../src/modules/event/attendees/event-attendees.service.js';
import { EventAttendanceRegistry } from '../../../src/modules/event/calendar/event-attendance.registry.js';
import { EventRejectedError } from '../../../src/modules/event/event-errors.js';
import { EventOnlineAccess } from '../../../src/modules/event/online/event-online-access.service.js';
import { EventOnlineRules } from '../../../src/modules/event/online/event-online-rules.js';
import {
  eventRow,
  fakeConfig,
  FakeEventStore,
  GROUP,
  MEMBER,
  ORGANIZER,
  OUTSIDER,
} from './support/event-fakes.js';

const HOST = 'aaaaaaaa-0000-4000-8000-0000000000a4';
const ATTENDEE = 'aaaaaaaa-0000-4000-8000-0000000000a5';
const INVITED = 'aaaaaaaa-0000-4000-8000-0000000000a6';
const ZOOM_LINK = 'https://us02web.zoom.us/j/81234567890?pwd=abc';

function onlineEvent(overrides: Parameters<typeof eventRow>[0] = {}) {
  return eventRow({
    status: 'published',
    format: 'online',
    onlineUrl: ZOOM_LINK,
    onlinePassword: 'bake42',
    onlineInstructions: 'Cameras on, please.',
    onlineProvider: 'zoom',
    onlineLinkHidden: true,
    ...overrides,
  });
}

function build(
  options: {
    event?: ReturnType<typeof eventRow>;
    policy?: 'organizer_choice' | 'always_hidden';
    rsvped?: readonly string[];
    brokenRsvps?: boolean;
    groupEditors?: readonly string[];
  } = {},
) {
  const store = new FakeEventStore();
  const event = store.seed(options.event ?? onlineEvent());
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
    { id: 'p2', eventId: event.id, userId: INVITED, status: 'Invited' },
  ] as never);

  const rbac = {
    can: vi.fn(async (userId: string) => (options.groupEditors ?? []).includes(userId)),
  };
  const groups = {
    contextFor: vi.fn(async () => ({ status: 'approved', visibility: 'public' })),
    isActiveMember: vi.fn(async () => false),
  };
  const access = new EventAccess(
    store as never,
    rbac as never,
    groups as never,
    {} as never,
    { isAccepted: async () => false, isLive: async () => false } as never,
    { isOn: async () => false } as never,
  );
  const attendance = new EventAttendanceRegistry();
  attendance.register({
    name: 'rsvp',
    eventIdsFor: async (userId) => {
      if (options.brokenRsvps === true) throw new Error('rsvp store down');
      return (options.rsvped ?? [ATTENDEE]).includes(userId) ? [event.id] : [];
    },
  });
  const config = fakeConfig({ 'event.online_link_policy': options.policy ?? 'organizer_choice' });
  const contexts = { forLocation: vi.fn(async () => ({})) };
  const online = new EventOnlineAccess(
    access,
    store as never,
    new EventAttendees(access, store as never, attendance),
    config,
    contexts as never,
  );
  return { online, event, store };
}

describe('link hidden until RSVP (EVT-8 acceptance)', () => {
  it.each([
    ['anonymous', null],
    ['an outsider', OUTSIDER],
    ['an invited, unanswered participant', INVITED],
  ])('withholds the link, password and instructions from %s', async (_label, viewer) => {
    const { online, event } = build();
    expect(await online.accessFor(viewer, event)).toEqual({
      provider: 'zoom',
      linkHidden: true,
      reason: 'rsvp_required',
      url: null,
      password: null,
      instructions: null,
    });
  });

  it.each([
    ['a Yes or Maybe RSVP', ATTENDEE],
    ['an accepted invitation', MEMBER],
  ])('shows it to %s', async (_label, viewer) => {
    const { online, event } = build();
    expect(await online.accessFor(viewer, event)).toEqual({
      provider: 'zoom',
      linkHidden: true,
      reason: 'attendee',
      url: ZOOM_LINK,
      password: 'bake42',
      instructions: 'Cameras on, please.',
    });
  });

  it('shows it to the organizer, a group editor and a host without an RSVP', async () => {
    const { online, event } = build({
      event: onlineEvent({ groupId: GROUP }),
      rsvped: [],
      groupEditors: [OUTSIDER],
    });
    expect((await online.accessFor(ORGANIZER, event))?.reason).toBe('organizer');
    expect((await online.accessFor(OUTSIDER, event))?.reason).toBe('organizer');
    expect(await online.accessFor(HOST, event)).toMatchObject({ reason: 'host', url: ZOOM_LINK });
  });

  it('shows it to anybody who may see the event when the organizer does not hide it', async () => {
    const { online, event } = build({ event: onlineEvent({ onlineLinkHidden: false }) });
    expect(await online.accessFor(null, event)).toMatchObject({
      linkHidden: false,
      reason: 'public',
      url: ZOOM_LINK,
    });
  });

  it('hides it everywhere under the always_hidden privacy rule, whatever the organizer chose', async () => {
    const { online, event } = build({
      event: onlineEvent({ onlineLinkHidden: false }),
      policy: 'always_hidden',
    });
    expect(await online.accessFor(null, event)).toMatchObject({ linkHidden: true, url: null });
    expect(await online.accessFor(ATTENDEE, event)).toMatchObject({ url: ZOOM_LINK });
  });

  it('withholds rather than reveals when the RSVP source cannot answer', async () => {
    const { online, event } = build({ brokenRsvps: true });
    expect(await online.accessFor(ATTENDEE, event)).toMatchObject({
      reason: 'rsvp_required',
      url: null,
    });
  });

  it('gives an in-person event no online half', async () => {
    const { online, event } = build({ event: eventRow({ status: 'published' }) });
    expect(await online.accessFor(ORGANIZER, event)).toBeNull();
  });

  it('treats a hybrid event as an online one', async () => {
    const { online, event } = build({ event: onlineEvent({ format: 'hybrid' }) });
    expect(await online.accessFor(OUTSIDER, event)).toMatchObject({ reason: 'rsvp_required' });
    expect(await online.accessFor(ATTENDEE, event)).toMatchObject({ reason: 'attendee' });
  });
});

const rules = (values: Record<string, unknown> = {}) => new EventOnlineRules(fakeConfig(values));
const fields = (overrides: Partial<Parameters<EventOnlineRules['check']>[0]> = {}) => ({
  format: 'online' as const,
  onlineUrl: ZOOM_LINK,
  onlinePassword: null,
  onlineInstructions: null,
  ...overrides,
});

async function fieldOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    if (error instanceof EventRejectedError) return error.details?.['field'];
    throw error;
  }
  return undefined;
}

describe('EventOnlineRules', () => {
  it('matches the link to its provider', async () => {
    expect(await rules().check(fields(), {})).toEqual({ onlineProvider: 'zoom' });
    expect(await rules().check(fields({ onlineUrl: null }), {})).toEqual({ onlineProvider: null });
  });

  it('refuses a link off the provider whitelist, and follows an administrator’s list', async () => {
    expect(
      await fieldOf(async () =>
        rules().check(fields({ onlineUrl: 'https://evil.example/j/1' }), {}),
      ),
    ).toBe('onlineUrl');
    const onlyMeet = rules({ 'event.online_providers': [ONLINE_PROVIDER_DEFAULTS[1]] });
    expect(await fieldOf(async () => onlyMeet.check(fields(), {}))).toBe('onlineUrl');
  });

  it.each([
    ['onlineUrl', ZOOM_LINK],
    ['onlinePassword', 'x'],
    ['onlineInstructions', 'x'],
  ] as const)('refuses %s on an in-person event', async (key, value) => {
    const bundle = fields({ format: 'in_person', onlineUrl: null, [key]: value });
    expect(await fieldOf(async () => rules().check(bundle, {}))).toBe(key);
  });

  it('accepts an in-person event with no online bundle', async () => {
    expect(await rules().check(fields({ format: 'in_person', onlineUrl: null }), {})).toEqual({
      onlineProvider: null,
    });
  });

  it('bounds instructions by event.online_instructions_max_length and the password by its ceiling', async () => {
    const short = rules({ 'event.online_instructions_max_length': 50 });
    expect(
      await fieldOf(async () => short.check(fields({ onlineInstructions: 'x'.repeat(51) }), {})),
    ).toBe('onlineInstructions');
    expect(
      await fieldOf(async () => rules().check(fields({ onlinePassword: 'x'.repeat(65) }), {})),
    ).toBe('onlinePassword');
  });

  it('refuses to publish an online or hybrid event without a link', () => {
    expect(() => rules().assertPublishable({ format: 'hybrid', onlineUrl: null })).toThrow(
      EventRejectedError,
    );
    expect(() =>
      rules().assertPublishable({ format: 'online', onlineUrl: ZOOM_LINK }),
    ).not.toThrow();
    expect(() => rules().assertPublishable({ format: 'in_person', onlineUrl: null })).not.toThrow();
  });
});
