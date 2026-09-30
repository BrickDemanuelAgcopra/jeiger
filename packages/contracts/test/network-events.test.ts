/**
 * Network events — P100b · `NET-1`, `EVT-1` (ADR-136).
 *
 * `networkEventAudience` is the private-group rule applied per participating
 * group, and every surface (the event page, a group's list, the search index)
 * asks it. A property test states the rule whole rather than case by case.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  CREATABLE_EVENT_TYPES,
  NETWORK_EVENT_GROUPS_MAX,
  NETWORK_EVENT_GROUPS_MIN,
  NETWORK_EVENT_TYPE,
  networkEventAudience,
  type NetworkEventGroupFacts,
} from '../src/index.js';

const group = fc.record({ approved: fc.boolean(), isPublic: fc.boolean() });

describe('networkEventAudience', () => {
  it('is nobody while the network is not approved, whatever its groups', () => {
    fc.assert(
      fc.property(fc.array(group, { maxLength: 8 }), (groups) => {
        expect(networkEventAudience(false, groups)).toBe('nobody');
      }),
    );
  });

  it('is everyone exactly when an approved group is public; members when approved groups are all private', () => {
    fc.assert(
      fc.property(fc.array(group, { maxLength: 8 }), (groups: NetworkEventGroupFacts[]) => {
        const approved = groups.filter((entry) => entry.approved);
        const expected =
          approved.length === 0
            ? 'nobody'
            : approved.some((entry) => entry.isPublic)
              ? 'everyone'
              : 'members';
        expect(networkEventAudience(true, groups)).toBe(expected);
      }),
    );
  });

  it('never lets a public group that is not approved open the event', () => {
    expect(
      networkEventAudience(true, [
        { approved: false, isPublic: true },
        { approved: true, isPublic: false },
      ]),
    ).toBe('members');
  });
});

describe('the network kind', () => {
  it('is `network` — the literal `events_network_kind_check` writes', () => {
    // The migration names it by hand (check-catalogues watches only the plain
    // IN form); a renamed kind fails here before it silently breaks the CHECK.
    expect(NETWORK_EVENT_TYPE).toBe('network');
    expect(CREATABLE_EVENT_TYPES).toContain(NETWORK_EVENT_TYPE);
  });

  it('runs in two or more groups, bounded on the wire', () => {
    expect(NETWORK_EVENT_GROUPS_MIN).toBe(2);
    expect(NETWORK_EVENT_GROUPS_MAX).toBeGreaterThan(NETWORK_EVENT_GROUPS_MIN);
  });
});
