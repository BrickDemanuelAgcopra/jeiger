/**
 * §40's community consoles, at the two seams a test can hold still (P55 ·
 * TASK-055).
 *
 * The screens themselves are Server Components over an API; what is worth
 * asserting without a server is the part that is a *decision* rather than a
 * fetch:
 *
 * 1. **the nav asks for the permission the API actually enforces** — P31's
 *    placeholders named group-scoped organizer keys that no internal role holds
 *    and no admin route has ever asked for, and nothing caught it for
 *    twenty-odd prompts because a nav permission is only a hint;
 * 2. **the screen presets are the §40 screens** — the Events section is six
 *    filters of one list, and a preset that stopped matching its screen's name
 *    would be a page quietly showing the wrong events.
 */

import { describe, expect, it } from 'vitest';
import { ATTENDANCE_STATUSES, EVENT_TYPES, PERMISSIONS } from '@jeiger/contracts';

import { navNodeAt, navSectionOf, NAV_SECTIONS } from '../../src/lib/nav';
import { ATTENDANCE_SCREENS } from '../../src/components/community/attendance-screen';
import { EVENT_SCREENS, type EventListQuery } from '../../src/lib/server/community';

/** The three §40 sections P55 builds. */
const COMMUNITY_SECTIONS = ['Groups', 'Events', 'RSVPs & Attendance'];

describe('the permission the community consoles are drawn with', () => {
  it('is permission.community.read on all three sections', () => {
    for (const label of COMMUNITY_SECTIONS) {
      const section = NAV_SECTIONS.find((node) => node.label === label);
      expect(section?.permission, `${label} asks for the wrong permission`).toBe(
        'permission.community.read',
      );
    }
  });

  it('is non-mutating, so the Read-only Auditor holds it by derivation', () => {
    /*
     * PRD §12 q220's answer, asserted where it matters to this app: if this key
     * were ever made mutating, the auditor's *derived* grant would silently
     * stop including it and three §40 sections would disappear from the sidebar
     * for the one role whose entire job is reading.
     */
    const permission = PERMISSIONS.find((entry) => entry.key === 'permission.community.read');
    expect(permission?.mutating).toBe(false);
    expect(permission?.scopes).toContain('internal');
  });

  it('is never a group-scoped organizer key', () => {
    // What P31's placeholders were. `permission.group.edit` and
    // `permission.event.edit` are held at a group, by organizers, and no
    // internal role has either — a section gated on one would be invisible to
    // every operator including the Super Admin.
    for (const label of COMMUNITY_SECTIONS) {
      const section = NAV_SECTIONS.find((node) => node.label === label);
      const permission = PERMISSIONS.find((entry) => entry.key === section?.permission);
      expect(permission?.scopes).not.toContain('group');
    }
  });
});

describe('the Events screens that are filters of one list', () => {
  it('has a preset for every §40 list screen it claims', () => {
    expect(Object.keys(EVENT_SCREENS).toSorted()).toEqual([
      'all',
      'community-elite',
      'date-events',
      'meetup-events',
      // P86c · `events.is_paid`, which is what the organizer said rather than
      // "has a ticket tier".
      'paid',
    ]);
  });

  it('leaves All unfiltered, which is what “All” means', () => {
    expect(EVENT_SCREENS.all).toEqual({});
  });

  it('names only kinds the catalogue knows', () => {
    for (const [screen, filter] of Object.entries<EventListQuery>(EVENT_SCREENS)) {
      for (const type of filter.type ?? []) {
        expect(EVENT_TYPES, `${screen} filters on an unknown kind`).toContain(type);
      }
    }
  });

  it('filters Paid on the organizer’s own answer and on nothing else', () => {
    // Not `status`, not a kind: any kind of event may be paid, and a draft
    // that says it charges is exactly the row somebody is looking for.
    expect(EVENT_SCREENS.paid).toEqual({ isPaid: true });
  });

  it('matches each screen to the nav node of the same name', () => {
    // The preset key *is* the URL segment, so a renamed §40 label that changed
    // a slug would leave a preset pointing at nothing.
    for (const screen of Object.keys(EVENT_SCREENS)) {
      expect(navNodeAt(`/events/${screen}`), `no §40 node for ${screen}`).toBeDefined();
    }
  });
});

describe('the §40 nodes P55 builds', () => {
  it('builds every Groups child', () => {
    const groups = navSectionOf('/groups');
    expect(groups?.children.every((child) => child.built)).toBe(true);
  });

  it('builds every Events child, each under the task that built its feature', () => {
    /*
     * A screen with no feature behind it is an empty table reading as "nobody
     * has ever made one" — the thing a console must not say by accident. Paid
     * stopped being that at P86c, when `events.is_paid` had rows behind it,
     * and Templates at P87b, when `EVT-10`'s blueprints did.
     */
    expect(navNodeAt('/events/paid')?.task).toBe('TASK-086');
    expect(navNodeAt('/events/paid')?.built).toBe(true);
    expect(navNodeAt('/events/templates')?.task).toBe('TASK-087');
    expect(navNodeAt('/events/templates')?.built).toBe(true);
    expect(navSectionOf('/events')?.children.every((child) => child.built)).toBe(true);
  });

  it('keeps Templates out of the one-list-per-filter preset table', () => {
    // Its five siblings are the same Events list under a different filter. A
    // blueprint has no date, no status and its own tables, so it is neither a
    // preset nor a row `EventScreen` could draw.
    expect(Object.keys(EVENT_SCREENS)).not.toContain('templates');
  });

  it('builds all five RSVPs & Attendance screens', () => {
    expect(navNodeAt('/rsvps-attendance/rsvps')?.built).toBe(true);
    for (const slug of ['waitlists', 'tickets', 'qr-check-ins', 'no-shows']) {
      const node = navNodeAt(`/rsvps-attendance/${slug}`);
      expect(node?.task, `${slug} should name the task that built it`).toBe('TASK-086');
      expect(node?.built, `${slug} should be built`).toBe(true);
    }
  });

  /*
   * P86c · the two attendance screens are one list under a different
   * `?status=`, exactly as the four Events screens are one list under a
   * different `type`. The preset table is read by both the pages and this
   * test, so "what does No-shows show" has one answer.
   */
  it('has a preset for both attendance screens and nothing else', () => {
    expect(Object.keys(ATTENDANCE_SCREENS).toSorted()).toEqual(['no-shows', 'qr-check-ins']);
  });

  it('names only the two statuses the catalogue has', () => {
    for (const filter of Object.values(ATTENDANCE_SCREENS)) {
      for (const status of filter.status) {
        expect(ATTENDANCE_STATUSES).toContain(status);
      }
    }
  });

  it('matches each attendance screen to the nav node of the same name', () => {
    for (const screen of Object.keys(ATTENDANCE_SCREENS)) {
      expect(navNodeAt(`/rsvps-attendance/${screen}`), screen).toBeDefined();
    }
  });

  /*
   * Neither screen may be a filter over "nobody has said". `rsvps.attendance`
   * is `null` until an organizer decides, and `null` is the absence of a row
   * rather than a third status (PRD §12 q643) — so a preset naming one would
   * be a screen promising a list the API cannot answer.
   */
  it('never filters on a status that means nobody decided', () => {
    const named = Object.values(ATTENDANCE_SCREENS).flatMap((filter) => [...filter.status]);
    expect(named).not.toContain('undecided');
    expect(named.toSorted()).toEqual(['checked_in', 'no_show']);
  });
});
