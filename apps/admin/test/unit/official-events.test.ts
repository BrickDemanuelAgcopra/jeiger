/**
 * Events ▸ Community/Elite's official-events console (P88f · `SOC-4`;
 * ADR-114).
 *
 * The console draws a lifecycle control only where `EventService` would accept
 * it, so the table is swept against the same `EVENT_STATUS_TRANSITIONS` the
 * service asserts, for every status and both sides of "has it ended". The form
 * reader is held to what the staff DTOs take — never a price, venue, group or
 * kind — and who may use it is read off the shipped RBAC catalogue, never a
 * role name written here.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import {
  EVENT_STATUSES,
  INTERNAL_ROLE_KEYS,
  canTransitionEventStatus,
  permissionsForRoles,
} from '@jeiger/contracts';

import {
  OFFICIAL_EVENTS_MANAGE,
  OFFICIAL_EVENT_OUTCOMES,
  OFFICIAL_EVENT_OUTCOME_OF,
  OFFICIAL_EVENT_TRANSITIONS,
  officialEventActions,
  officialEventBodyOf,
  officialEventEditable,
  officialEventPath,
  toOfficialEventOutcome,
} from '../../src/lib/official-events';
import { navNodeAt } from '../../src/lib/nav';

const NOW = new Date('2026-09-25T12:00:00.000Z');
const PAST = '2026-09-20T18:00:00.000Z';
const FUTURE = '2026-10-20T18:00:00.000Z';

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

describe('the lifecycle controls', () => {
  it('offers exactly what the service accepts, for every status and either side of the end', () => {
    for (const status of EVENT_STATUSES) {
      for (const startsAt of [null, PAST, FUTURE]) {
        const actions = officialEventActions({ status, startsAt, durationMin: 60 }, NOW);
        const ended = startsAt === PAST;

        // Publish: draft → published (archived → published is restore).
        expect(actions.includes('publish')).toBe(
          status === 'draft' && canTransitionEventStatus(status, 'published'),
        );
        // Cancel: published → cancelled.
        expect(actions.includes('cancel')).toBe(
          status === 'published' && canTransitionEventStatus(status, 'cancelled'),
        );
        // Archive: legal, and a published event only once it has ended.
        expect(actions.includes('archive')).toBe(
          canTransitionEventStatus(status, 'archived') && (status === 'cancelled' || ended),
        );
        expect(actions.includes('restore')).toBe(status === 'archived');
        expect(actions.includes('delete')).toBe(status === 'draft');
      }
    }
  });

  it('never offers a move the transition table forbids', () => {
    const target = {
      publish: 'published',
      cancel: 'cancelled',
      archive: 'archived',
    } as const;
    for (const status of EVENT_STATUSES) {
      for (const action of officialEventActions({ status, startsAt: PAST, durationMin: 0 }, NOW)) {
        if (action in target) {
          expect(canTransitionEventStatus(status, target[action as keyof typeof target])).toBe(
            true,
          );
        }
      }
    }
  });

  it('edits a draft or a published event only — `EventService.update`’s guard', () => {
    expect(EVENT_STATUSES.filter((status) => officialEventEditable(status))).toEqual([
      'draft',
      'published',
    ]);
  });

  it('reads an outcome back only from its closed list, and names one for every move', () => {
    expect(toOfficialEventOutcome('published')).toBe('published');
    expect(toOfficialEventOutcome('<script>')).toBeUndefined();
    expect(toOfficialEventOutcome(['published'])).toBeUndefined();
    for (const transition of OFFICIAL_EVENT_TRANSITIONS) {
      expect(OFFICIAL_EVENT_OUTCOMES).toContain(OFFICIAL_EVENT_OUTCOME_OF[transition]);
    }
  });
});

describe('the form reader', () => {
  it('turns a wall clock and its zone into the instant, with the contracts’ own arithmetic', () => {
    const read = officialEventBodyOf(
      form({
        title: 'City Picnic',
        date: '2026-10-25',
        time: '12:00',
        timezone: 'Europe/London',
        durationMin: '120',
        format: 'in_person',
        locationId: '6c9f0f35-1a8d-4c4a-9f0b-2f7f0a3b9a11',
        address: 'Hyde Park',
      }),
      'create',
    );
    expect(read).toEqual({
      ok: true,
      body: {
        title: 'City Picnic',
        // 25 October 2026 is the first day of GMT again: noon is 12:00Z.
        startsAt: '2026-10-25T12:00:00.000Z',
        timezone: 'Europe/London',
        durationMin: 120,
        format: 'in_person',
        locationId: '6c9f0f35-1a8d-4c4a-9f0b-2f7f0a3b9a11',
        address: 'Hyde Park',
      },
    });
  });

  it('leaves an empty control out of a create, and clears it on an edit', () => {
    const create = officialEventBodyOf(form({ title: 'Picnic', address: '  ' }), 'create');
    expect(create).toEqual({ ok: true, body: { title: 'Picnic' } });

    const update = officialEventBodyOf(form({ title: 'Picnic', address: '' }), 'update');
    expect(update.ok && update.body).toMatchObject({
      address: null,
      description: null,
      locationId: null,
    });
    // A title and a start are never cleared: the API cannot hold an event without them.
    const empty = officialEventBodyOf(form({}), 'update');
    expect(empty.ok).toBe(true);
    if (empty.ok) {
      expect('title' in empty.body).toBe(false);
      expect('startsAt' in empty.body).toBe(false);
    }
  });

  it('refuses half a start, an unknown zone, a bad length and a city that is not an id', () => {
    const read = officialEventBodyOf(
      form({
        title: 'x',
        date: '2026-10-25',
        durationMin: '0',
        format: 'teleport',
        locationId: 'London',
      }),
      'create',
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.fieldErrors.map((error) => error.path).toSorted()).toEqual(
      ['date', 'durationMin', 'format', 'locationId'].toSorted(),
    );
    const zone = officialEventBodyOf(
      form({ title: 'x', date: '2026-10-25', time: '12:00', timezone: 'Mars/Olympus' }),
      'create',
    );
    expect(zone.ok || zone.fieldErrors.map((error) => error.path)).toEqual(['timezone']);
  });

  it('needs a title to create', () => {
    const read = officialEventBodyOf(form({}), 'create');
    expect(read.ok || read.fieldErrors.map((error) => error.path)).toEqual(['title']);
  });

  it('never writes a price, a venue, a group or a kind, whatever the browser sends', () => {
    const read = officialEventBodyOf(
      form({
        title: 'x',
        isPaid: 'true',
        venueBusinessId: '6c9f0f35-1a8d-4c4a-9f0b-2f7f0a3b9a11',
        groupId: '6c9f0f35-1a8d-4c4a-9f0b-2f7f0a3b9a11',
        type: 'meetup',
      }),
      'create',
    );
    expect(read).toEqual({ ok: true, body: { title: 'x' } });
  });

  it('has no control for them either', () => {
    const source = readFileSync(
      join(process.cwd(), 'src', 'components', 'community', 'official-events.tsx'),
      'utf8',
    );
    for (const field of ['isPaid', 'venueBusinessId', 'groupId', 'recurrence', 'rrule']) {
      expect(source.includes(`name="${field}"`), field).toBe(false);
    }
  });
});

describe('who the console is for', () => {
  it('asks the permission the staff routes ask, held by the internal roles the catalogue says', () => {
    expect(OFFICIAL_EVENTS_MANAGE).toBe('permission.community.manage');
    const holders = INTERNAL_ROLE_KEYS.filter((role) =>
      permissionsForRoles([role]).includes(OFFICIAL_EVENTS_MANAGE),
    );
    // Derived, not written: whoever the catalogue grants it to. The Read-only
    // Auditor must not be among them — it sees the console and no control.
    expect(holders).not.toContain('readonly_auditor');
    expect(holders.length).toBeGreaterThan(0);
  });

  it('lives under the Community/Elite node, which reads with the non-mutating half', () => {
    const node = navNodeAt('/events/community-elite');
    expect(node?.built).toBe(true);
    expect(node?.permission).toBe('permission.community.read');
    expect(officialEventPath('abc')).toBe('/events/community-elite/abc');
  });
});
