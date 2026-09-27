/**
 * The contracts half of TASK-094j's leftovers from the Phase-3 gate.
 *
 * - q453: `dateModeRequirementOf` reads only a catalogued requirement.
 * - q450: `dateInviteeMatches` offers the active matches, in order.
 * - q459: every status the phone prints has a label, and no label is the enum.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  DATE_MODE_REQUIREMENTS,
  dateInviteeMatches,
  dateModeRequirementOf,
  EVENT_PARTICIPANT_STATUS_LABELS,
  EVENT_PARTICIPANT_STATUSES,
  MATCH_STATUSES,
  PROPOSAL_ROUND_STATUS_LABELS,
  PROPOSAL_ROUND_STATUSES,
  TICKET_ORDER_STATUS_LABELS,
  TICKET_ORDER_STATUSES,
} from '../src/index.js';

describe('dateModeRequirementOf (q453)', () => {
  it('answers each catalogued requirement', () => {
    for (const requires of DATE_MODE_REQUIREMENTS) {
      expect(dateModeRequirementOf({ reason: 'mode', requires })).toBe(requires);
    }
  });

  it('answers nothing for anything else', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const answer = dateModeRequirementOf(value);
        return (
          answer === undefined || (DATE_MODE_REQUIREMENTS as readonly unknown[]).includes(answer)
        );
      }),
    );
    expect(dateModeRequirementOf({ reason: 'mode', requires: 'passport' })).toBeUndefined();
    expect(dateModeRequirementOf(null)).toBeUndefined();
    expect(dateModeRequirementOf('photo_verification')).toBeUndefined();
  });
});

describe('dateInviteeMatches (q450)', () => {
  it('keeps exactly the active matches, in the order given', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ id: fc.uuid(), status: fc.constantFrom(...MATCH_STATUSES) })),
        (matches) => {
          const offered = dateInviteeMatches(matches);
          expect(offered).toEqual(matches.filter((match) => match.status === 'active'));
        },
      ),
    );
  });
});

describe('status labels (q459)', () => {
  it.each([
    ['participant', EVENT_PARTICIPANT_STATUSES, EVENT_PARTICIPANT_STATUS_LABELS],
    ['round', PROPOSAL_ROUND_STATUSES, PROPOSAL_ROUND_STATUS_LABELS],
    ['ticket order', TICKET_ORDER_STATUSES, TICKET_ORDER_STATUS_LABELS],
  ] as const)('labels every %s status', (_name, statuses, labels) => {
    expect(Object.keys(labels).toSorted()).toEqual([...statuses].toSorted());
    for (const label of Object.values(labels)) expect(label.trim().length).toBeGreaterThan(0);
  });

  it('never prints the camel-cased enum on the phone', () => {
    expect(EVENT_PARTICIPANT_STATUS_LABELS.CounterProposed).not.toBe('CounterProposed');
  });
});
