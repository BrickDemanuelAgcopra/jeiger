/**
 * P55's admin wire shapes for §40's Groups, Events and RSVPs & Attendance
 * consoles.
 *
 * The assertions worth making about a derived schema are not "does it have the
 * fields" — `.pick()` and `.extend()` guarantee that — but the two things a
 * derivation can still get wrong:
 *
 * 1. **what was deliberately left out stays out**, which `.strict()` turns from
 *    a comment into a failure (the online bundle, above all);
 * 2. **what was added is actually reachable**, because a `.pick()` of a key the
 *    source schema later renames is a compile error and a `.extend()` of one it
 *    already had is a silent override.
 */

import { describe, expect, it } from 'vitest';

import {
  AdminEventListSchema,
  AdminEventQuerySchema,
  AdminEventRulesSchema,
  AdminEventSchema,
  AdminGroupSchema,
  AdminProposalDetailSchema,
  AdminProposalSchema,
  AdminRsvpSchema,
  AdminVenueBookingSchema,
  EVENT_TYPE_RULES,
  EventTypeRuleStateSchema,
} from '../src/index.js';

const ID = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const OTHER = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const NOW = '2026-09-15T10:00:00.000Z';

const wireEvent = {
  id: ID,
  type: 'date',
  status: 'published',
  groupId: null,
  organizerUserId: OTHER,
  title: 'Dinner',
  startsAt: NOW,
  durationMin: 90,
  timezone: 'Europe/Berlin',
  format: 'in_person',
  isPaid: false,
  venueBusinessId: OTHER,
  currency: 'EUR',
  createdFromProductId: null,
  seriesId: null,
  occurrenceStartsAt: null,
  publishedAt: NOW,
  cancelledAt: null,
  cancelReason: null,
  createdAt: NOW,
  updatedAt: NOW,
  state: 'Sent',
  costSchemeId: OTHER,
};

describe('AdminEventSchema', () => {
  it('carries publication and negotiation state as two different columns', () => {
    const parsed = AdminEventSchema.parse(wireEvent);
    // The distinction P43's header draws: `status` is publication and `state`
    // is PDD §8.1. An event can be published and never confirmed, and a console
    // showing one column would hide exactly that.
    expect(parsed.status).toBe('published');
    expect(parsed.state).toBe('Sent');
  });

  it('refuses the online bundle, so a list cannot leak a meeting link', () => {
    // P49's rule, enforced rather than documented: `EventOnlineAccess` is the
    // one decision service, and lists never carry what it decides.
    expect(() =>
      AdminEventSchema.parse({ ...wireEvent, online: { url: 'https://zoom.test/j/1' } }),
    ).toThrow();
    expect(() => AdminEventSchema.parse({ ...wireEvent, onlineUrl: 'https://z.test' })).toThrow();
    // And the description, which is a body rather than a list column.
    expect(() => AdminEventSchema.parse({ ...wireEvent, description: 'x' })).toThrow();
  });

  it('accepts a series occurrence, which is what Recurring filters on', () => {
    const parsed = AdminEventSchema.parse({
      ...wireEvent,
      seriesId: OTHER,
      occurrenceStartsAt: NOW,
    });
    expect(parsed.seriesId).toBe(OTHER);
  });

  it('pages as a list envelope', () => {
    expect(AdminEventListSchema.parse({ items: [wireEvent], total: 1 }).total).toBe(1);
  });
});

describe('AdminEventQuerySchema', () => {
  it('takes the repeated filters the §40 screens are made of', () => {
    const parsed = AdminEventQuerySchema.parse({
      type: ['community', 'elite_only'],
      format: ['online', 'hybrid'],
      status: ['published'],
      recurring: true,
      isPaid: false,
      limit: 25,
    });
    expect(parsed.type).toEqual(['community', 'elite_only']);
    expect(parsed.format).toEqual(['online', 'hybrid']);
  });

  it('is empty for the All screen and refuses an invented filter', () => {
    expect(AdminEventQuerySchema.parse({})).toEqual({});
    expect(() => AdminEventQuerySchema.parse({ organizer: OTHER })).toThrow();
    expect(() => AdminEventQuerySchema.parse({ type: ['nope'] })).toThrow();
  });
});

describe('AdminEventRulesSchema', () => {
  const rules = {
    types: EVENT_TYPE_RULES.map((rule) => ({
      type: rule.type,
      featureKey: rule.featureKey,
      flagKey: rule.flagKey,
      flagOn: rule.flagKey === null,
      standaloneOnly: rule.type === 'date',
      unindexed: rule.type === 'date' || rule.type === 'elite_only',
    })),
    attributeFeatureKeys: {
      online: 'event.online',
      hybrid: 'event.hybrid',
      paid: 'event.ticketing',
    },
    limits: {
      maxThemeProducts: 5,
      maxTopics: 5,
      maxParticipants: 50,
      titleMaxLength: 120,
      descriptionMaxLength: 5_000,
    },
  };

  it('describes every kind the catalogue knows', () => {
    const parsed = AdminEventRulesSchema.parse(rules);
    expect(parsed.types).toHaveLength(EVENT_TYPE_RULES.length);
  });

  it('treats an ungated kind as on, because nothing can turn it off', () => {
    const parsed = AdminEventRulesSchema.parse(rules);
    const standard = parsed.types.find((entry) => entry.type === 'standard');
    expect(standard?.flagKey).toBeNull();
    expect(standard?.flagOn).toBe(true);
  });

  it('refuses a rule row with no flag state, which would render as "off"', () => {
    const { flagOn: _omitted, ...withoutState } = rules.types[0]!;
    expect(() => EventTypeRuleStateSchema.parse(withoutState)).toThrow();
  });
});

describe('AdminGroupSchema', () => {
  const wireGroup = {
    id: ID,
    slug: 'running-club',
    name: 'Running club',
    description: null,
    coverMediaId: null,
    // P82b · §25 rows 4 and 5. `toGroupResponse` always sends all three: the
    // branding pair is the *rendering* (an organizer gets the stored columns,
    // everyone else gets them only while `upgrades.branding` holds), and
    // `sponsors` is the approved strip in the organizer's order.
    logoMediaId: null,
    websiteUrl: null,
    sponsors: [],
    upgrades: { branding: false, sponsors: false },
    categoryId: null,
    locationId: null,
    currency: 'GBP',
    topicIds: [],
    socialLinks: [],
    status: 'pending',
    visibility: 'private',
    privacyLocked: false,
    membershipPolicy: 'approval',
    photoRequired: false,
    primaryOrganizerId: OTHER,
    memberCount: 3,
    hiddenForViewer: [],
    createdAt: NOW,
    updatedAt: NOW,
    decisionNote: null,
    decidedBy: null,
    decidedAt: null,
    duplicateOfId: OTHER,
    duplicateScore: 0.82,
    policyFindings: [],
    createdBy: OTHER,
  };

  it('carries the evidence a decision is made from', () => {
    const parsed = AdminGroupSchema.parse(wireGroup);
    expect(parsed.duplicateScore).toBe(0.82);
    expect(parsed.policyFindings).toEqual([]);
  });

  it('is still a group, so a status the catalogue does not know is refused', () => {
    expect(() => AdminGroupSchema.parse({ ...wireGroup, status: 'archived-ish' })).toThrow();
  });
});

describe('AdminProposalSchema', () => {
  const wireProposal = {
    eventId: ID,
    eventTitle: 'Dinner',
    eventType: 'date',
    organizerUserId: OTHER,
    state: 'PartiallyAccepted',
    scheme: 'FIFTY_FIFTY',
    startsAt: NOW,
    inviteExpiresAt: NOW,
    maxRounds: 3,
    roundsUsed: 1,
    counts: { Invited: 1, Accepted: 1, Rejected: 0, CounterProposed: 0 },
    createdAt: NOW,
    updatedAt: NOW,
  };

  it('parses a live negotiation', () => {
    expect(AdminProposalSchema.parse(wireProposal).roundsUsed).toBe(1);
  });

  it('accepts an event with no scheme chosen yet', () => {
    expect(
      AdminProposalSchema.parse({ ...wireProposal, scheme: null, maxRounds: null }).scheme,
    ).toBeNull();
  });

  it('reuses the organizer console’s participant shape for the round history', () => {
    const detail = AdminProposalDetailSchema.parse({
      proposal: wireProposal,
      participants: [
        {
          participantId: OTHER,
          name: 'Ada',
          status: 'CounterProposed',
          sharePct: 50,
          respondedAt: NOW,
          linkOpen: false,
          roundsUsed: 1,
          pendingRoundId: OTHER,
          rounds: [
            {
              id: OTHER,
              roundNo: 1,
              status: 'pending',
              proposedPct: 40,
              proposedStartsAt: null,
              proposedVenue: null,
              createdAt: NOW,
              expiresAt: NOW,
              decidedAt: null,
            },
          ],
        },
      ],
      transitions: [
        { id: OTHER, fromState: 'Draft', toState: 'Sent', trigger: 'send', occurredAt: NOW },
      ],
    });
    expect(detail.participants[0]?.rounds[0]?.roundNo).toBe(1);
    expect(detail.transitions[0]?.fromState).toBe('Draft');
  });
});

describe('the rows that are another console’s rows', () => {
  it('adds the venue name and nothing else to a booking', () => {
    const parsed = AdminVenueBookingSchema.parse({
      id: ID,
      eventId: OTHER,
      eventTitle: 'Dinner',
      businessId: OTHER,
      businessName: 'Trattoria',
      slotStart: NOW,
      slotEnd: NOW,
      partySize: 2,
      status: 'requested',
      proposedSlot: null,
      capacityBlocked: false,
      preorder: [],
      notes: null,
      conversationId: null,
      decidedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(parsed.businessName).toBe('Trattoria');
  });

  it('adds the account to an RSVP, which the attendee’s own view never needed', () => {
    const parsed = AdminRsvpSchema.parse({
      id: ID,
      eventId: OTHER,
      userId: OTHER,
      displayName: null,
      status: 'going',
      guests: 1,
      answers: [],
      respondedAt: NOW,
    });
    expect(parsed.userId).toBe(OTHER);
    expect(parsed.displayName).toBeNull();
  });
});
