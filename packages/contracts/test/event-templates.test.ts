/**
 * The event-template vocabulary (P87b · `EVT-10`).
 *
 * Three claims are worth a test, and the first two are the ones a reviewer
 * cannot check by reading:
 *
 * 1. **`template` is not a kind an `events` row may be**, and the three places
 *    that now depend on it agree — the CHECK the migration writes, the
 *    `produces_type` catalogue, and `eventTypeTakesRsvps`, which said `true`
 *    for it until this prompt.
 * 2. **A template cannot hold a field the event form does not have.** The
 *    content is the field set `EventService.copy` carries, minus the kind and
 *    the group; a field added to one and not the other is what this pins.
 * 3. **`null` disappears rather than being passed through.** `CreateEventInput`
 *    spells an absent field `?:`, and `create` branches on `!== undefined` to
 *    decide whether to verify a venue at all — so a `null` that survived would
 *    ask it to look up a venue that is not there.
 */

import { describe, expect, it } from 'vitest';
import {
  CREATABLE_EVENT_TYPES,
  CreatableEventTypeSchema,
  EVENT_TYPES,
  EventTemplateContentInputSchema,
  EventTemplateContentSchema,
  EventTemplateSchema,
  eventTemplateContent,
  eventTemplateEventFields,
  eventTypeTakesRsvps,
  isCreatableEventType,
} from '../src/index.js';

describe('`template` is a capability name, not a kind of event', () => {
  it('leaves `template` out of the kinds an `events` row may be', () => {
    expect(CREATABLE_EVENT_TYPES).not.toContain('template');
    expect([...CREATABLE_EVENT_TYPES, 'template'].toSorted()).toEqual([...EVENT_TYPES].toSorted());
  });

  it('keeps it in `EVENT_TYPES`, where `event_type_rules` needs it', () => {
    // The row that pairs `event.create.template` with the `event_templates`
    // flag. Dropping it from the catalogue would take the capability with it.
    expect(EVENT_TYPES).toContain('template');
  });

  it('refuses `template` as a produced kind', () => {
    expect(CreatableEventTypeSchema.safeParse('template').success).toBe(false);
    expect(CreatableEventTypeSchema.safeParse('meetup').success).toBe(true);
    expect(isCreatableEventType('template')).toBe(false);
  });

  it('no longer says a template takes RSVPs', () => {
    // It answered `true` before P87b — a blueprint with a capacity, a waitlist
    // and a check-in door, and no start.
    expect(eventTypeTakesRsvps('template')).toBe(false);
    expect(eventTypeTakesRsvps('standard')).toBe(true);
  });
});

describe('the content is the event form, minus the kind, the group and the date', () => {
  it('holds exactly the fields `copy` carries', () => {
    expect(Object.keys(EventTemplateContentSchema.shape).toSorted()).toEqual(
      [
        'address',
        'categoryId',
        'currency',
        'description',
        'directions',
        'durationMin',
        'format',
        'hosts',
        'isPaid',
        'locationId',
        'onlineLinkHidden',
        'themeProductIds',
        'timezone',
        'title',
        'topicIds',
        'venueBusinessId',
      ].toSorted(),
    );
  });

  it('has no date, no kind and no group', () => {
    for (const absent of ['startsAt', 'type', 'groupId', 'occurrenceStartsAt']) {
      expect(Object.keys(EventTemplateContentSchema.shape)).not.toContain(absent);
    }
  });

  it('refuses a field the event form does not have', () => {
    const extra = { ...eventTemplateContent({}), seriesId: 'x' };
    expect(EventTemplateContentSchema.safeParse(extra).success).toBe(false);
    expect(EventTemplateContentInputSchema.safeParse({ seriesId: 'x' }).success).toBe(false);
  });

  it('never carries an online link or password', () => {
    // A meeting URL is per-occurrence and is gated per viewer
    // (`EventOnlineAccess`); `copy` leaves it behind for the same reason.
    for (const secret of ['onlineUrl', 'onlinePassword', 'onlineInstructions']) {
      expect(Object.keys(EventTemplateContentSchema.shape)).not.toContain(secret);
    }
  });
});

describe('eventTemplateContent', () => {
  it('fills an empty template with the three defaults `create` applies', () => {
    expect(eventTemplateContent({})).toEqual({
      title: null,
      description: null,
      durationMin: null,
      timezone: null,
      format: 'in_person',
      isPaid: false,
      onlineLinkHidden: true,
      venueBusinessId: null,
      locationId: null,
      address: null,
      directions: null,
      categoryId: null,
      currency: null,
      themeProductIds: [],
      topicIds: [],
      hosts: [],
    });
  });

  it('parses as its own schema, whatever it was given', () => {
    expect(EventTemplateContentSchema.safeParse(eventTemplateContent({})).success).toBe(true);
    expect(
      EventTemplateContentSchema.safeParse(
        eventTemplateContent({ title: 'Quiz night', format: 'online', isPaid: true }),
      ).success,
    ).toBe(true);
  });

  it('turns an absent host account into a stored null', () => {
    const content = eventTemplateContent({ hosts: [{ name: 'Ada', role: 'speaker' }] });
    expect(content.hosts).toEqual([{ userId: null, name: 'Ada', role: 'speaker' }]);
  });
});

describe('eventTemplateEventFields', () => {
  it('drops every null rather than passing it through', () => {
    const fields = eventTemplateEventFields(eventTemplateContent({}));
    for (const key of [
      'title',
      'description',
      'durationMin',
      'timezone',
      'venueBusinessId',
      'locationId',
      'address',
      'directions',
      'categoryId',
      'currency',
    ]) {
      expect(Object.hasOwn(fields, key), `${key} survived as a null`).toBe(false);
    }
  });

  it('keeps the three the form always sends', () => {
    expect(eventTemplateEventFields(eventTemplateContent({}))).toMatchObject({
      format: 'in_person',
      isPaid: false,
      onlineLinkHidden: true,
      themeProductIds: [],
      topicIds: [],
      hosts: [],
    });
  });

  it('carries what the template does say', () => {
    const fields = eventTemplateEventFields(
      eventTemplateContent({
        title: 'Quiz night',
        durationMin: 120,
        venueBusinessId: '11111111-1111-4111-8111-111111111111',
        currency: 'GBP',
        themeProductIds: ['22222222-2222-4222-8222-222222222222'],
        hosts: [{ userId: '33333333-3333-4333-8333-333333333333', name: 'Ada', role: 'host' }],
      }),
    );
    expect(fields).toMatchObject({
      title: 'Quiz night',
      durationMin: 120,
      venueBusinessId: '11111111-1111-4111-8111-111111111111',
      currency: 'GBP',
      themeProductIds: ['22222222-2222-4222-8222-222222222222'],
      hosts: [{ userId: '33333333-3333-4333-8333-333333333333', name: 'Ada', role: 'host' }],
    });
  });

  it('copies the arrays rather than aliasing the stored body', () => {
    const content = eventTemplateContent({ topicIds: ['44444444-4444-4444-8444-444444444444'] });
    const fields = eventTemplateEventFields(content);
    fields.topicIds.push('55555555-5555-4555-8555-555555555555');
    expect(content.topicIds).toHaveLength(1);
  });
});

describe('the wire shape', () => {
  const template = {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Quiz night',
    producesType: 'standard' as const,
    version: 3,
    content: eventTemplateContent({}),
    appliedCount: 2,
    createdAt: '2026-09-24T10:00:00.000Z',
    updatedAt: '2026-09-24T10:00:00.000Z',
  };

  it('parses a template without its versions', () => {
    expect(EventTemplateSchema.safeParse(template).success).toBe(true);
  });

  it('refuses a version below one', () => {
    expect(EventTemplateSchema.safeParse({ ...template, version: 0 }).success).toBe(false);
  });

  it('refuses a produced kind of `template`', () => {
    expect(EventTemplateSchema.safeParse({ ...template, producesType: 'template' }).success).toBe(
      false,
    );
  });
});
