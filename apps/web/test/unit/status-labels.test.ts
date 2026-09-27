/**
 * PRD §12 q459 — the phone words a status with the contracts' labels, the web
 * with its message catalogue. The two are the same English, and this test is
 * what keeps them so: a catalogue edit that is not made in contracts (or the
 * reverse) fails here, rather than as a phone that says something the web
 * does not.
 */

import {
  EVENT_PARTICIPANT_STATUS_LABELS,
  EVENT_PARTICIPANT_STATUSES,
  PROPOSAL_ROUND_STATUS_LABELS,
  PROPOSAL_ROUND_STATUSES,
  TICKET_ORDER_STATUS_LABELS,
  TICKET_ORDER_STATUSES,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import en from '../../messages/en.json';

type Messages = Record<string, unknown>;

function at(path: string): Messages {
  let node: unknown = en;
  for (const key of path.split('.')) {
    node = (node as Messages)[key];
  }
  if (node === null || typeof node !== 'object') throw new Error(`no messages at ${path}`);
  return node as Messages;
}

describe('status labels (q459)', () => {
  it.each(['events.participants.status', 'events.costShare.status'])(
    '%s is EVENT_PARTICIPANT_STATUS_LABELS',
    (path) => {
      expect(Object.keys(EVENT_PARTICIPANT_STATUS_LABELS).toSorted()).toEqual(
        [...EVENT_PARTICIPANT_STATUSES].toSorted(),
      );
      expect(at(path)).toEqual(EVENT_PARTICIPANT_STATUS_LABELS);
    },
  );

  it('the responses console round status is PROPOSAL_ROUND_STATUS_LABELS', () => {
    expect(Object.keys(PROPOSAL_ROUND_STATUS_LABELS).toSorted()).toEqual(
      [...PROPOSAL_ROUND_STATUSES].toSorted(),
    );
    expect(at('invitations.console.roundStatus')).toEqual(PROPOSAL_ROUND_STATUS_LABELS);
  });

  it.each(['tickets.status', 'tickets.order.status'])(
    '%s is TICKET_ORDER_STATUS_LABELS',
    (path) => {
      expect(Object.keys(TICKET_ORDER_STATUS_LABELS).toSorted()).toEqual(
        [...TICKET_ORDER_STATUSES].toSorted(),
      );
      expect(at(path)).toEqual(TICKET_ORDER_STATUS_LABELS);
    },
  );
});
