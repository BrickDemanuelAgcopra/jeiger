import { describe, expect, it } from 'vitest';

import {
  aggregateCounts,
  ageBandOf,
  canTransitionRsvp,
  CONFIG_KEYS,
  DOMAIN_EVENT_NAMES,
  eventTypeTakesRsvps,
  isRegistrationForm,
  RSVP_EVENT_TYPES,
  RSVP_STATUSES,
  RsvpQuestionSchema,
  RsvpSettingsWriteSchema,
  RsvpWriteSchema,
  type RsvpQuestion,
} from '../src/index.js';

const question = (overrides: Partial<RsvpQuestion> = {}): RsvpQuestion => ({
  id: 'diet',
  type: 'text',
  label: 'Anything we should know?',
  required: false,
  ...overrides,
});

describe('RSVP statuses (RSVP-1)', () => {
  it('lets an attendee change their mind but never undo a removal', () => {
    expect(canTransitionRsvp('going', 'maybe', 'attendee')).toBe(true);
    expect(canTransitionRsvp('not_going', 'going', 'attendee')).toBe(true);
    for (const to of RSVP_STATUSES)
      expect(canTransitionRsvp('removed', to, 'attendee')).toBe(false);
  });

  it('lets an organizer add and remove, and nobody else remove', () => {
    expect(canTransitionRsvp('removed', 'going', 'organizer')).toBe(true);
    expect(canTransitionRsvp('going', 'removed', 'organizer')).toBe(true);
    for (const from of RSVP_STATUSES)
      expect(canTransitionRsvp(from, 'removed', 'attendee')).toBe(false);
  });
});

describe('which events take RSVPs (q258)', () => {
  it('leaves out the two kinds attended through event_participants', () => {
    expect(eventTypeTakesRsvps('date')).toBe(false);
    expect(eventTypeTakesRsvps('meetup')).toBe(false);
    expect(eventTypeTakesRsvps('standard')).toBe(true);
    expect(RSVP_EVENT_TYPES).toContain('community');
  });
});

describe('questions and forms (q263)', () => {
  it('treats one optional free-text question as the basic RSVP question', () => {
    expect(isRegistrationForm([])).toBe(false);
    expect(isRegistrationForm([question()])).toBe(false);
  });

  it('treats two questions, a typed field or a required answer as a form', () => {
    expect(isRegistrationForm([question(), question({ id: 'size' })])).toBe(true);
    expect(isRegistrationForm([question({ required: true })])).toBe(true);
    expect(isRegistrationForm([RsvpQuestionSchema.parse({ ...question(), type: 'yes_no' })])).toBe(
      true,
    );
  });

  it('requires options on a choice question and refuses them elsewhere', () => {
    expect(
      RsvpQuestionSchema.safeParse(question({ type: 'dropdown', options: ['S'] })).success,
    ).toBe(false);
    expect(
      RsvpQuestionSchema.safeParse(question({ type: 'dropdown', options: ['S', 'M'] })).success,
    ).toBe(true);
    expect(RsvpQuestionSchema.safeParse(question({ options: ['S', 'M'] })).success).toBe(false);
  });

  it('still reads a P48 question as the new shape (P100d)', () => {
    expect(
      RsvpQuestionSchema.parse({ ...question(), type: 'single_select', options: ['S', 'M'] }),
    ).toMatchObject({ type: 'dropdown', options: ['S', 'M'] });
    expect(
      RsvpQuestionSchema.safeParse({ ...question(), type: 'single_select', options: ['S'] })
        .success,
    ).toBe(false);
  });
});

describe('settings and responses', () => {
  it('refuses a window that closes before it opens, and duplicate question ids', () => {
    const base = { capacity: 20, maxGuests: 1 };
    expect(
      RsvpSettingsWriteSchema.safeParse({
        ...base,
        opensAt: '2026-10-02T10:00:00.000Z',
        closesAt: '2026-10-01T10:00:00.000Z',
      }).success,
    ).toBe(false);
    expect(
      RsvpSettingsWriteSchema.safeParse({ ...base, questions: [question(), question()] }).success,
    ).toBe(false);
    expect(RsvpSettingsWriteSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });

  it('accepts only Yes or Maybe as a response, with non-negative guests', () => {
    expect(RsvpWriteSchema.parse({ response: 'going' })).toEqual({
      response: 'going',
      guests: 0,
      answers: [],
    });
    expect(RsvpWriteSchema.safeParse({ response: 'not_going' }).success).toBe(false);
    expect(RsvpWriteSchema.safeParse({ response: 'going', guests: -1 }).success).toBe(false);
  });
});

describe('aggregation rule', () => {
  it('withholds a distribution fewer than k people answered', () => {
    expect(aggregateCounts(new Map([['woman', 4]]), 5)).toBeNull();
  });

  it('suppresses every row under k and reports how many people it hid', () => {
    expect(
      aggregateCounts(
        new Map([
          ['woman', 6],
          ['man', 7],
          ['non_binary', 2],
        ]),
        5,
      ),
    ).toEqual({
      rows: [
        { key: 'man', count: 7 },
        { key: 'woman', count: 6 },
      ],
      suppressed: 2,
    });
  });

  it('never bands a minor', () => {
    expect(ageBandOf(17)).toBeUndefined();
    expect(ageBandOf(18)).toBe('18-24');
    expect(ageBandOf(35)).toBe('35-44');
    expect(ageBandOf(80)).toBe('55+');
  });
});

describe('catalogues', () => {
  it('adds the rsvp config rules and the rsvp.updated event', () => {
    const keys = CONFIG_KEYS.map((definition) => definition.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'rsvp.max_capacity',
        'rsvp.max_guests_per_rsvp',
        'rsvp.insights_min_cohort',
        'rsvp.reminder_offsets_minutes',
      ]),
    );
    expect(DOMAIN_EVENT_NAMES).toContain('rsvp.updated');
  });
});
