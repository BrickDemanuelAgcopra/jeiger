/**
 * `BroadcastStore` over a fake manager (P88a): the parameters each statement
 * binds, the lock order, and how rows are mapped. The SQL itself — the CTEs,
 * the unique recipient key, the lateral inbox join — runs against PostgreSQL
 * in `broadcasts.integration.test.ts`.
 */

import { describe, expect, it } from 'vitest';
import type { DataSource } from 'typeorm';

import {
  BroadcastStore,
  type BroadcastRecord,
} from '../../../src/modules/notification/broadcasts/broadcast.store.js';

interface Call {
  readonly sql: string;
  readonly params: readonly unknown[];
}

function harness(answers: unknown[][] = []) {
  const calls: Call[] = [];
  const query = async (sql: string, params: readonly unknown[] = []) => {
    calls.push({ sql, params });
    return answers.shift() ?? [];
  };
  const manager = { query };
  const dataSource = {
    manager,
    query,
    transaction: async <T>(work: (m: typeof manager) => Promise<T>) => work(manager),
  };
  const store = new BroadcastStore(dataSource as Partial<DataSource> as DataSource);
  return { store, calls, manager: manager as never };
}

const CREATED = '2026-09-20T10:00:00.000Z';

const ROW = {
  id: 'b-1',
  subject_type: 'event',
  subject_id: 'ev-1',
  subject_name: 'Picnic',
  sender_user_id: 'u-1',
  sender_name: 'Alex',
  audience_kind: 'going',
  custom_user_ids: null,
  segment_id: null,
  segment_rules: null,
  title: 'Moved',
  body: 'We moved indoors.',
  status: 'queued',
  targeted_count: '12',
  page_count: 0,
  created_at: CREATED,
  completed_at: null,
};

describe('BroadcastStore', () => {
  it('takes the sender’s lock before the subject’s, namespaced', async () => {
    const h = harness();
    await h.store.lockForThrottle('u-1', 'event', 'ev-1', h.manager);
    expect(h.calls.map((call) => call.params)).toEqual([
      ['broadcast:sender:u-1'],
      ['broadcast:subject:event:ev-1'],
    ]);
  });

  it('reads the throttle windows as Dates', async () => {
    const h = harness([[{ created_at: CREATED }], [{ created_at: new Date(CREATED) }]]);
    const since = new Date('2026-09-19T00:00:00.000Z');
    expect(await h.store.subjectSentSince('group', 'g-1', since, h.manager)).toEqual([
      new Date(CREATED),
    ]);
    expect(await h.store.senderSentSince('u-1', since, h.manager)).toEqual([new Date(CREATED)]);
    expect(h.calls[0]?.params).toEqual(['group', 'g-1', since]);
    expect(h.calls[1]?.params).toEqual(['u-1', since]);
  });

  it('inserts a broadcast at the service’s instant, copying a custom list', async () => {
    const h = harness([
      [ROW],
      [{ ...ROW, custom_user_ids: ['u-2'], completed_at: '2026-09-20T11:00:00.000Z' }],
      [
        {
          ...ROW,
          audience_kind: 'segment',
          segment_id: 'seg-1',
          segment_rules: [{ kind: 'joined_within', days: 30 }],
        },
      ],
    ]);
    const at = new Date(CREATED);
    const base = {
      subjectType: 'event' as const,
      subjectId: 'ev-1',
      subjectName: 'Picnic',
      senderUserId: 'u-1',
      senderName: 'Alex',
      audienceKind: 'going' as const,
      customUserIds: null,
      segmentId: null,
      segmentRules: null,
      title: 'Moved',
      body: 'We moved indoors.',
      targetedCount: 12,
    };
    const record = await h.store.insert(base, at, h.manager);
    expect(record).toEqual<BroadcastRecord>({
      id: 'b-1',
      subjectType: 'event',
      subjectId: 'ev-1',
      subjectName: 'Picnic',
      senderUserId: 'u-1',
      senderName: 'Alex',
      audienceKind: 'going',
      customUserIds: null,
      segmentId: null,
      segmentRules: null,
      title: 'Moved',
      body: 'We moved indoors.',
      status: 'queued',
      targetedCount: 12,
      pageCount: 0,
      createdAt: new Date(CREATED),
      completedAt: null,
    });
    expect(h.calls[0]?.params[6]).toBeNull();
    expect(h.calls[0]?.params[8]).toBeNull();
    expect(h.calls[0]?.params[12]).toBe(at);

    const custom = await h.store.insert(
      { ...base, audienceKind: 'custom' as never, customUserIds: ['u-2'] },
      at,
      h.manager,
    );
    expect(h.calls[1]?.params[6]).toEqual(['u-2']);
    expect(custom.completedAt).toEqual(new Date('2026-09-20T11:00:00.000Z'));

    // P100e: a campaign's rules are written as JSON beside its segment's id.
    const rules = [{ kind: 'joined_within' as const, days: 30 }];
    await h.store.insert(
      { ...base, audienceKind: 'segment' as never, segmentId: 'seg-1', segmentRules: rules },
      at,
      h.manager,
    );
    expect(h.calls[2]?.params[7]).toBe('seg-1');
    expect(h.calls[2]?.params[8]).toBe(JSON.stringify(rules));
  });

  it('finds, locks and lists broadcasts; undefined when there is none', async () => {
    const h = harness([[ROW], [], [ROW], [], [ROW, ROW]]);
    expect((await h.store.findById('b-1'))?.id).toBe('b-1');
    expect(await h.store.findById('b-2', h.manager)).toBeUndefined();
    expect((await h.store.lockById('b-1', h.manager))?.id).toBe('b-1');
    expect(await h.store.lockById('b-2', h.manager)).toBeUndefined();
    expect(h.calls[2]?.sql).toContain('FOR UPDATE');
    expect(await h.store.listForSubject('event', 'ev-1', 20)).toHaveLength(2);
    expect(h.calls[4]?.params).toEqual(['event', 'ev-1', 20]);
  });

  it('adds recipients once, and asks nothing for an empty page', async () => {
    const h = harness([[{ user_id: 'u-2' }]]);
    expect(await h.store.addRecipients('b-1', [], 0, h.manager)).toEqual([]);
    expect(h.calls).toHaveLength(0);
    expect(await h.store.addRecipients('b-1', ['u-2', 'u-3'], 1, h.manager)).toEqual(['u-2']);
    expect(h.calls[0]?.params).toEqual(['b-1', ['u-2', 'u-3'], 1]);
  });

  it('marks a page sent and completes a broadcast once', async () => {
    const h = harness([[], [{ id: 'b-1' }], []]);
    await h.store.markPageSent('b-1', 2, h.manager);
    expect(h.calls[0]?.params).toEqual(['b-1', 2]);
    const at = new Date(CREATED);
    expect(await h.store.complete('b-1', 'sent', at)).toBe(true);
    expect(await h.store.complete('b-1', 'failed', at, h.manager)).toBe(false);
    expect(h.calls[2]?.params).toEqual(['b-1', 'failed', at]);
  });

  it('answers whether an account was a recipient, and records the first open', async () => {
    const h = harness([[{ '?column?': 1 }], []]);
    expect(await h.store.isRecipient('b-1', 'u-2')).toBe(true);
    expect(await h.store.isRecipient('b-1', 'u-3')).toBe(false);
    const at = new Date(CREATED);
    await h.store.markOpened('b-1', 'u-2', at);
    expect(h.calls[2]?.params).toEqual(['b-1', 'u-2', at]);
  });

  it('recomputes the figures, zero for a broadcast with no row', async () => {
    const h = harness([
      [{ id: 'b-1', notified: '3', opened: 1, inbox_delivered: 2, inbox_read: '1' }],
    ]);
    expect((await h.store.trackingFor([])).size).toBe(0);
    expect(h.calls).toHaveLength(0);
    const first = { id: 'b-1', targetedCount: 4 } as BroadcastRecord;
    const second = { id: 'b-2', targetedCount: 9 } as BroadcastRecord;
    const tracking = await h.store.trackingFor([first, second]);
    expect(tracking.get('b-1')).toEqual({
      targeted: 4,
      notified: 3,
      inboxDelivered: 2,
      inboxRead: 1,
      opened: 1,
    });
    expect(tracking.get('b-2')).toEqual({
      targeted: 9,
      notified: 0,
      inboxDelivered: 0,
      inboxRead: 0,
      opened: 0,
    });
    expect(h.calls[0]?.params).toEqual([['b-1', 'b-2']]);
  });

  it('erases what an account sent and received, counting both', async () => {
    const h = harness([[{ n: 2 }], [{ n: 3 }], [], []]);
    expect(await h.store.erase('u-1', h.manager)).toBe(5);
    expect(await h.store.erase('u-1', h.manager)).toBe(0);
  });

  it('exports what an account sent and received', async () => {
    const h = harness([
      [ROW],
      [
        { broadcast_id: 'b-1', created_at: CREATED, opened_at: null },
        { broadcast_id: 'b-2', created_at: CREATED, opened_at: '2026-09-21T00:00:00.000Z' },
      ],
    ]);
    expect(await h.store.sentBy('u-1')).toHaveLength(1);
    expect(await h.store.receivedBy('u-1')).toEqual([
      { broadcastId: 'b-1', receivedAt: new Date(CREATED), openedAt: null },
      {
        broadcastId: 'b-2',
        receivedAt: new Date(CREATED),
        openedAt: new Date('2026-09-21T00:00:00.000Z'),
      },
    ]);
  });

  it('runs a unit of work in a transaction', async () => {
    const h = harness();
    expect(await h.store.transaction(async () => 7)).toBe(7);
  });
});
