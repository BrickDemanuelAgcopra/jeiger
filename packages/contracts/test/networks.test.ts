/**
 * Pro Networks' vocabulary (P100a · `NET-1`; ADR-135): the two state machines
 * and the decision table an administrator drives, which must agree with them.
 */

import { describe, expect, it } from 'vitest';

import {
  LIVE_NETWORK_GROUP_STATUSES,
  NETWORK_DECISIONS,
  NETWORK_DECISION_SOURCES,
  NETWORK_DECISION_TARGETS,
  NETWORK_GROUP_STATUSES,
  NETWORK_GROUP_TRANSITIONS,
  NETWORK_STATUSES,
  NETWORK_STATUS_TRANSITIONS,
  NetworkCreateInputSchema,
  NetworkDecisionInputSchema,
  NetworkUpdateInputSchema,
  REACHING_NETWORK_STATUSES,
  canTransitionNetwork,
  canTransitionNetworkGroup,
} from '../src/networks.js';

describe('the network state machine', () => {
  it('names every status as a source, and only statuses as targets', () => {
    expect(Object.keys(NETWORK_STATUS_TRANSITIONS).toSorted()).toEqual(
      [...NETWORK_STATUSES].toSorted(),
    );
    for (const targets of Object.values(NETWORK_STATUS_TRANSITIONS)) {
      for (const target of targets) expect(NETWORK_STATUSES).toContain(target);
    }
  });

  it('treats rejected and closed as terminal', () => {
    for (const to of NETWORK_STATUSES) {
      expect(canTransitionNetwork('rejected', to)).toBe(false);
      expect(canTransitionNetwork('closed', to)).toBe(false);
    }
  });

  it('lets only an approved network reach its groups', () => {
    expect([...REACHING_NETWORK_STATUSES]).toEqual(['approved']);
  });

  it('agrees with every administrator decision', () => {
    for (const decision of NETWORK_DECISIONS) {
      const target = NETWORK_DECISION_TARGETS[decision];
      expect(NETWORK_DECISION_SOURCES[decision].length).toBeGreaterThan(0);
      for (const from of NETWORK_DECISION_SOURCES[decision]) {
        expect(canTransitionNetwork(from, target), `${decision}: ${from} → ${target}`).toBe(true);
      }
    }
  });

  it('never lets an administrator decide a closed network back to life', () => {
    for (const decision of NETWORK_DECISIONS) {
      expect(NETWORK_DECISION_SOURCES[decision]).not.toContain('closed');
      expect(NETWORK_DECISION_SOURCES[decision]).not.toContain('rejected');
    }
  });
});

describe('a group in a network', () => {
  it('names every status as a source, and only statuses as targets', () => {
    expect(Object.keys(NETWORK_GROUP_TRANSITIONS).toSorted()).toEqual(
      [...NETWORK_GROUP_STATUSES].toSorted(),
    );
    for (const targets of Object.values(NETWORK_GROUP_TRANSITIONS)) {
      for (const target of targets) expect(NETWORK_GROUP_STATUSES).toContain(target);
    }
  });

  it('ends every membership in a terminal status', () => {
    for (const terminal of ['declined', 'removed', 'left'] as const) {
      expect(NETWORK_GROUP_TRANSITIONS[terminal]).toEqual([]);
    }
    // A group leaves only once it is in; an invitation is declined or withdrawn.
    expect(canTransitionNetworkGroup('invited', 'left')).toBe(false);
    expect(canTransitionNetworkGroup('active', 'declined')).toBe(false);
  });

  it('keeps the live pair the partial unique index covers', () => {
    expect([...LIVE_NETWORK_GROUP_STATUSES]).toEqual(['invited', 'active']);
  });
});

describe('inputs', () => {
  it('refuses an unknown field and a non-URL website', () => {
    expect(NetworkCreateInputSchema.safeParse({ name: 'Hikers', extra: 1 }).success).toBe(false);
    expect(NetworkCreateInputSchema.safeParse({ name: 'Hikers', websiteUrl: 'nope' }).success).toBe(
      false,
    );
    expect(NetworkCreateInputSchema.safeParse({ name: '  Hikers ' }).data).toEqual({
      name: 'Hikers',
    });
  });

  it('spells "clear" as null and "leave alone" as absent', () => {
    expect(NetworkUpdateInputSchema.parse({ logoMediaId: null })).toEqual({ logoMediaId: null });
    expect(NetworkUpdateInputSchema.parse({})).toEqual({});
  });

  it('accepts only a catalogued decision', () => {
    expect(NetworkDecisionInputSchema.safeParse({ decision: 'approve' }).success).toBe(true);
    expect(NetworkDecisionInputSchema.safeParse({ decision: 'close' }).success).toBe(false);
  });
});
