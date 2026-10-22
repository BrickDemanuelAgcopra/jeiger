/**
 * P52's event wire schemas and the cost-share helpers the form uses.
 *
 * The payloads are shaped exactly like `toEventResponse` /
 * `toOrganizerEventResponse` / `toParticipantResponse` build them, including
 * the list form (`online.reason: null`, no `saved`/`album`/`reviewComposer`).
 */

import { describe, expect, it } from 'vitest';

import {
  allocateMinor,
  CostShareViewSchema,
  CostShareWriteSchema,
  EventFormRulesSchema,
  EventPageSchema,
  EventParticipantSchema,
  EventSchema,
  EventViewSchema,
  isOrganizerEvent,
  OrganizerEventSchema,
  participantCapFor,
  perPersonEstimate,
  previewCustomShareErrors,
  splitCostShareErrors,
} from '../src/index.js';

const ID = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const OTHER = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const NOW = '2026-09-15T10:00:00.000Z';

const publicEvent = {
  id: ID,
  type: 'date',
  status: 'published',
  groupId: null,
  organizerUserId: OTHER,
  title: 'Dinner',
  description: '<p>Hi</p>',
  startsAt: NOW,
  durationMin: 120,
  timezone: 'Europe/London',
  format: 'hybrid',
  isPaid: false,
  venueBusinessId: OTHER,
  locationId: null,
  address: null,
  directions: null,
  categoryId: null,
  coverMediaId: null,
  currency: 'GBP',
  createdFromProductId: OTHER,
  themeProductIds: [OTHER],
  topicIds: [],
  hosts: [{ userId: null, name: 'Ada', role: 'speaker' }],
  publishedAt: NOW,
  cancelledAt: null,
  cancelReason: null,
  online: {
    provider: 'zoom',
    linkHidden: true,
    reason: 'rsvp_required',
    url: null,
    password: null,
    instructions: null,
  },
  seriesId: null,
  occurrenceStartsAt: null,
  saved: false,
  album: { photoCount: 0, canContribute: false },
  reviewComposer: { shown: false, reason: 'not_started' },
  createdAt: NOW,
  updatedAt: NOW,
};

const organizerEvent = {
  ...publicEvent,
  onlineUrl: 'https://zoom.us/j/1',
  onlinePassword: null,
  onlineInstructions: null,
  onlineLinkHidden: true,
  hasManagedMeeting: false,
  seriesDetached: false,
  state: 'Sent',
};

describe('event wire', () => {
  it('parses the public view and refuses it as an organizer view', () => {
    expect(EventSchema.parse(publicEvent).title).toBe('Dinner');
    expect(OrganizerEventSchema.safeParse(publicEvent).success).toBe(false);
  });

  it('parses the organizer view, and the union tells the two apart', () => {
    const view = EventViewSchema.parse(organizerEvent);
    expect(isOrganizerEvent(view)).toBe(true);
    expect(isOrganizerEvent(EventViewSchema.parse(publicEvent))).toBe(false);
  });

  it('parses a list row: no per-viewer extras, online reason null', () => {
    const { saved: _s, album: _a, reviewComposer: _r, ...row } = publicEvent;
    const page = EventPageSchema.parse({
      items: [{ ...row, online: { ...row.online, reason: null } }],
      total: 1,
    });
    expect(page.items).toHaveLength(1);
  });

  it('refuses a field the API does not send', () => {
    expect(EventSchema.safeParse({ ...publicEvent, state: 'Draft' }).success).toBe(false);
  });

  it('parses a participant', () => {
    expect(
      EventParticipantSchema.parse({
        id: ID,
        userId: null,
        name: 'Sam',
        email: 'sam@example.test',
        phone: null,
        status: 'Invited',
        createdAt: NOW,
      }).status,
    ).toBe('Invited');
  });

  it('parses the form rules', () => {
    expect(
      EventFormRulesSchema.parse({
        maxThemeProducts: 5,
        maxTopics: 5,
        maxParticipants: 50,
        titleMaxLength: 120,
        descriptionMaxLength: 5000,
      }).maxTopics,
    ).toBe(5);
  });
});

describe('cost-share view carries the configured steps', () => {
  it('requires pctSteps', () => {
    const view = {
      eventId: ID,
      eventType: 'meetup',
      state: 'Draft',
      scheme: 'CUSTOM',
      estimate: {
        currency: 'GBP',
        computedMinor: 0,
        complete: true,
        overrideMinor: null,
        effectiveMinor: 0,
        lines: [],
      },
      rows: [],
      errors: [],
      inviteExpiresAt: null,
      maxRounds: null,
      plannedHeadcount: null,
    };
    expect(CostShareViewSchema.safeParse(view).success).toBe(false);
    expect(CostShareViewSchema.parse({ ...view, pctSteps: [10, 20] }).pctSteps).toEqual([10, 20]);
  });

  it('carries the planned headcount, two or more, or null (TASK-132)', () => {
    const view = {
      eventId: ID,
      eventType: 'meetup',
      state: 'Draft',
      scheme: 'EQUAL',
      estimate: {
        currency: 'GBP',
        computedMinor: 0,
        complete: true,
        overrideMinor: null,
        effectiveMinor: 0,
        lines: [],
      },
      rows: [],
      errors: [],
      inviteExpiresAt: null,
      maxRounds: null,
      pctSteps: [10],
    };
    expect(CostShareViewSchema.safeParse(view).success).toBe(false);
    expect(CostShareViewSchema.parse({ ...view, plannedHeadcount: 6 }).plannedHeadcount).toBe(6);
    expect(CostShareViewSchema.safeParse({ ...view, plannedHeadcount: 1 }).success).toBe(false);
    expect(
      CostShareWriteSchema.safeParse({ eventType: 'meetup', scheme: 'EQUAL', plannedHeadcount: 1 })
        .success,
    ).toBe(false);
    expect(
      CostShareWriteSchema.parse({ eventType: 'meetup', scheme: 'EQUAL', plannedHeadcount: null })
        .plannedHeadcount,
    ).toBeNull();
  });
});

describe('form helpers', () => {
  it('perPersonEstimate quotes the bill’s own rounding, the remainder on the organizer (TASK-132)', () => {
    // 90.00 over three: 34% / 33% / 33%.
    expect(perPersonEstimate(9_000, 3)).toEqual({ perPersonMinor: 2_970, organizerMinor: 3_060 });
    expect(perPersonEstimate(12_000, 4)).toEqual({ perPersonMinor: 3_000, organizerMinor: 3_000 });
    expect(perPersonEstimate(9_000, 1)).toBeNull();
  });

  it('allocateMinor hands out every cent', () => {
    expect(allocateMinor(1001, [40, 30, 30])).toEqual([401, 300, 300]);
    expect(() => allocateMinor(100, [50, 40])).toThrow(RangeError);
  });

  it('splits errors into rows and the table', () => {
    const { byParty, general } = splitCostShareErrors([
      { field: 'shares[1].pct', code: 'not_in_steps', message: 'x', party: ID },
      { field: 'shares', code: 'sum_not_100', message: 'y' },
    ]);
    expect(byParty.get(ID)?.map((error) => error.code)).toEqual(['not_in_steps']);
    expect(byParty.has('organizer')).toBe(false);
    expect(general.map((error) => error.code)).toEqual(['sum_not_100']);
  });

  it('previews the engine: a step outside the list names its row; a bad total names none', () => {
    const steps = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    const errors = previewCustomShareErrors(
      [
        { party: 'organizer', pct: 30 },
        { party: ID, pct: 35 },
        { party: OTHER, pct: 30 },
      ],
      steps,
    );
    expect(errors.map((error) => [error.code, error.party])).toEqual([
      ['not_in_steps', ID],
      ['sum_not_100', undefined],
    ]);
    expect(
      previewCustomShareErrors(
        [
          { party: 'organizer', pct: 40 },
          { party: ID, pct: 60 },
        ],
        steps,
      ),
    ).toEqual([]);
  });

  it('caps a Date Event at one invitee and any other kind at the configured maximum', () => {
    expect(participantCapFor('date', 50)).toBe(1);
    expect(participantCapFor('meetup', 50)).toBe(50);
  });
});
