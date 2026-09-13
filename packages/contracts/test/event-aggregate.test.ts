/**
 * P43's event vocabulary (`EVT-1`, `EVT-2`, `EVT-6`).
 *
 * Its own file rather than a section of `event.test.ts`, which pins P01's
 * state and apportionment shapes. Four things here are rules rather than
 * shapes:
 *
 * - **Every kind has exactly one rule**, its feature key is catalogued, and its
 *   flag really gates that key. A flag named in `EVENT_TYPE_RULES` that did not
 *   list the key in `gates` would read as enforced and be decorative, because
 *   `can()` step 1 asks the *flag* catalogue, not this one.
 * - **The attribute keys are the §29 matrix's own**, not duplicates.
 * - **The publication machine** is walked over every pair.
 * - **A participant is reachable** and **a host is an account**.
 */

import { describe, expect, it } from 'vitest';

import {
  attributeFeatureKeysFor,
  canTransitionEventStatus,
  EVENT_CREATE_FEATURE_KEYS,
  EVENT_STATUS_TRANSITIONS,
  EVENT_STATUSES,
  EVENT_TYPE_RULES,
  EVENT_TYPES,
  EventDraftWriteSchema,
  EventHostWriteSchema,
  EventParticipantWriteSchema,
  featureKeyForEventType,
  STANDALONE_ONLY_EVENT_TYPES,
  UNINDEXED_EVENT_TYPES,
  type EventStatus,
} from '../src/event.js';
import { isFeatureKey } from '../src/feature-keys.js';
import { flagKeyDefinition, flagsGating } from '../src/flag-keys.js';

describe('EVENT_TYPE_RULES (EVT-1, "each type individually flaggable")', () => {
  it('gives every kind exactly one rule', () => {
    expect(EVENT_TYPE_RULES.map((rule) => rule.type).toSorted()).toEqual(
      [...EVENT_TYPES].toSorted(),
    );
  });

  it('names a catalogued feature key for every kind', () => {
    for (const type of EVENT_TYPES) {
      expect(isFeatureKey(featureKeyForEventType(type)), type).toBe(true);
    }
    expect(new Set(EVENT_CREATE_FEATURE_KEYS).size).toBe(EVENT_TYPES.length);
  });

  it('names only flags that really gate the kind’s key', () => {
    // The enforcement reads the flag catalogue. A rule naming a flag whose
    // `gates` omitted the key would be a switch that switches nothing.
    for (const rule of EVENT_TYPE_RULES) {
      if (rule.flagKey === null) {
        expect(flagsGating(rule.featureKey), rule.type).toEqual([]);
      } else {
        expect(flagKeyDefinition(rule.flagKey)?.gates, rule.type).toContain(rule.featureKey);
        expect(flagsGating(rule.featureKey), rule.type).toContain(rule.flagKey);
      }
    }
  });

  it('keeps the ordinary event and the Meetup Event unflagged', () => {
    // A flag seeded off would switch off the most basic thing an organizer does.
    expect(flagsGating('event.create.standard')).toEqual([]);
    expect(flagsGating('event.create.meetup')).toEqual([]);
  });
});

describe('attribute capabilities', () => {
  it('reuses the §29 matrix’s keys for format and price', () => {
    expect(attributeFeatureKeysFor({ format: 'in_person', isPaid: false })).toEqual([]);
    expect(attributeFeatureKeysFor({ format: 'online', isPaid: false })).toEqual(['event.online']);
    expect(attributeFeatureKeysFor({ format: 'hybrid', isPaid: true })).toEqual([
      'event.hybrid',
      'event.ticketing',
    ]);
  });
});

describe('the publication lifecycle', () => {
  const ALLOWED: ReadonlyArray<readonly [EventStatus, EventStatus]> = [
    ['draft', 'published'],
    ['published', 'cancelled'],
    ['published', 'archived'],
    ['cancelled', 'archived'],
    ['archived', 'published'],
    ['archived', 'cancelled'],
  ];

  it('allows exactly the six documented moves over all sixteen pairs', () => {
    const allowed = new Set(ALLOWED.map(([from, to]) => `${from}->${to}`));
    for (const from of EVENT_STATUSES) {
      for (const to of EVENT_STATUSES) {
        expect({ from, to, can: canTransitionEventStatus(from, to) }).toEqual({
          from,
          to,
          can: allowed.has(`${from}->${to}`),
        });
      }
    }
  });

  it('never republishes a cancelled event directly', () => {
    // Everyone who held a place was told it was off.
    expect(EVENT_STATUS_TRANSITIONS.cancelled).not.toContain('published');
  });

  it('has no path back to draft', () => {
    for (const status of EVENT_STATUSES) {
      expect(EVENT_STATUS_TRANSITIONS[status]).not.toContain('draft');
    }
  });
});

describe('EVT-2 and indexing rules', () => {
  it('keeps a Date Event standalone', () => {
    expect(STANDALONE_ONLY_EVENT_TYPES).toEqual(['date']);
  });

  it('keeps a date and an Elite-only event out of the directory', () => {
    expect([...UNINDEXED_EVENT_TYPES].toSorted()).toEqual(['date', 'elite_only']);
  });
});

describe('EventParticipantWriteSchema (EVT-6)', () => {
  it('accepts a contact without an account, and an account without a contact', () => {
    expect(
      EventParticipantWriteSchema.safeParse({ name: 'Ada', email: 'ada@example.test' }).success,
    ).toBe(true);
    expect(
      EventParticipantWriteSchema.safeParse({ name: 'Ada', phone: '+442079460958' }).success,
    ).toBe(true);
    expect(
      EventParticipantWriteSchema.safeParse({
        name: 'Ada',
        userId: 'aaaaaaaa-0000-4000-8000-000000000001',
      }).success,
    ).toBe(true);
  });

  it('refuses a participant nobody could reach', () => {
    expect(EventParticipantWriteSchema.safeParse({ name: 'Ada' }).success).toBe(false);
  });

  it('refuses a malformed address and a malformed number', () => {
    expect(
      EventParticipantWriteSchema.safeParse({ name: 'Ada', email: 'not-an-address' }).success,
    ).toBe(false);
    expect(EventParticipantWriteSchema.safeParse({ name: 'Ada', phone: '12' }).success).toBe(false);
  });
});

describe('EventHostWriteSchema', () => {
  it('lets a speaker be a name and requires a host to be an account', () => {
    expect(EventHostWriteSchema.safeParse({ name: 'Grace', role: 'speaker' }).success).toBe(true);
    expect(EventHostWriteSchema.safeParse({ name: 'Grace', role: 'host' }).success).toBe(false);
  });
});

describe('EventDraftWriteSchema (HOME-4, P43 additions)', () => {
  it('accepts a preselected venue and the reserved match id', () => {
    expect(
      EventDraftWriteSchema.safeParse({
        fromProductId: 'bbbbbbbb-0000-4000-8000-000000000001',
        type: 'date',
        venueBusinessId: 'cccccccc-0000-4000-8000-000000000001',
        matchId: 'dddddddd-0000-4000-8000-000000000001',
      }).success,
    ).toBe(true);
  });
});
