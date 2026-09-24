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
import { EVENT_TYPES, PERMISSIONS } from '@jeiger/contracts';

import { navNodeAt, navSectionOf, NAV_SECTIONS } from '../../src/lib/nav';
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

  it('leaves Paid and Templates to the tasks that build the features', () => {
    // A screen for either would be an empty table reading as "nobody has ever
    // sold a ticket" — which is the one thing a console must not say by accident.
    expect(navNodeAt('/events/paid')?.task).toBe('TASK-086c');
    expect(navNodeAt('/events/templates')?.task).toBe('TASK-087');
    expect(navNodeAt('/events/paid')?.built).toBe(false);
  });

  it('builds RSVPs and leaves the other four attendance screens to TASK-086c', () => {
    expect(navNodeAt('/rsvps-attendance/rsvps')?.built).toBe(true);
    for (const slug of ['waitlists', 'tickets', 'qr-check-ins', 'no-shows']) {
      const node = navNodeAt(`/rsvps-attendance/${slug}`);
      expect(node?.task, `${slug} should name the task that builds it`).toBe('TASK-086c');
      expect(node?.built).toBe(false);
    }
  });
});
