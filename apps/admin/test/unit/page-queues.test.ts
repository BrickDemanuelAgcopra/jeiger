import { describe, expect, it } from 'vitest';
import {
  BUSINESS_POST_REVIEW_STATUSES,
  SPONSOR_STATUSES,
  SPONSOR_TRANSITIONS,
} from '@jeiger/contracts';

import {
  POST_QUEUES,
  POST_QUEUE_IDS,
  SPONSOR_QUEUES,
  SPONSOR_QUEUE_IDS,
  offsetOf,
  postQueueOf,
  sponsorQueueOf,
} from '@/lib/page-queues';
import { NAV_NODES } from '@/lib/nav';

describe('every catalogued state has a screen', () => {
  /*
   * The P55 rule: a queue that only offered `pending` would hide every
   * decision ever made, and a value added to the catalogue later would become
   * a row nobody can find.
   */
  it('offers one post queue per review status', () => {
    expect(POST_QUEUE_IDS.map((id) => POST_QUEUES[id].reviewStatus).toSorted()).toEqual(
      [...BUSINESS_POST_REVIEW_STATUSES].toSorted(),
    );
  });

  it('offers one sponsor queue per status', () => {
    expect(SPONSOR_QUEUE_IDS.map((id) => SPONSOR_QUEUES[id].status).toSorted()).toEqual(
      [...SPONSOR_STATUSES].toSorted(),
    );
  });

  it('opens on the one that needs a person', () => {
    expect(POST_QUEUES[postQueueOf(undefined)].reviewStatus).toBe('pending');
    expect(SPONSOR_QUEUES[sponsorQueueOf(undefined)].status).toBe('pending');
  });

  it('reads an unknown tab as the default rather than echoing it', () => {
    expect(postQueueOf('../../etc/passwd')).toBe('pending');
    expect(sponsorQueueOf('<script>')).toBe('pending');
  });
});

describe('the page offset', () => {
  it('is a non-negative integer or nothing', () => {
    expect(offsetOf('25')).toBe(25);
    expect(offsetOf(undefined)).toBe(0);
    expect(offsetOf('-25')).toBe(0);
    expect(offsetOf('2.5')).toBe(0);
    expect(offsetOf('1e400')).toBe(0);
    expect(offsetOf('drop table')).toBe(0);
  });
});

describe('the sponsor decision this console offers', () => {
  /*
   * The buttons come from the shipped transition table rather than a list in
   * the component, so the console cannot offer a move the service would refuse
   * under its row lock.
   */
  it('offers nothing on a removed sponsor, which is terminal', () => {
    expect(SPONSOR_TRANSITIONS.removed).toEqual([]);
  });

  it('lets an approved sponsor go back to the queue', () => {
    // Which is what an organizer's edit triggers: otherwise an approved logo
    // could quietly become a different sponsor.
    expect(SPONSOR_TRANSITIONS.approved).toContain('pending');
  });
});

describe('the two nav nodes this task builds', () => {
  it('names the permission its own routes ask', () => {
    const posts = NAV_NODES.find((node) => node.path === '/content/business-posts');
    expect(posts?.built).toBe(true);
    // `/admin/business-posts` asks one key for the queue and both decisions.
    expect(posts?.permission).toBe('permission.content.moderate');

    const sponsors = NAV_NODES.find((node) => node.path === '/enterprise-networks/sponsors');
    expect(sponsors?.built).toBe(true);
    /*
     * **Not** the section's `permission.enterprise.manage`. `/admin/sponsors`
     * asks `permission.community.read` to see the queue, and a node claiming
     * the section's key would tell a Community Manager who can work this queue
     * that they cannot — a nav permission only decides what to offer, so
     * nothing else would catch it (the P55 rule).
     */
    expect(sponsors?.permission).toBe('permission.community.read');
  });
});
