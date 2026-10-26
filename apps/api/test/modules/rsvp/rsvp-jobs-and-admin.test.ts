/**
 * The `rsvp` queue's two jobs, and the three §40 consoles they feed (P86a ·
 * `RSVP-2`, `RSVP-3`; ADR-103).
 */

import { UnrecoverableError } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';

import {
  AdminAttendanceController,
  AdminWaitlistsController,
} from '../../../src/modules/rsvp/admin-waitlists.controller.js';
import { RsvpQueueProcessor } from '../../../src/modules/rsvp/rsvp.processor.js';
import { ALICE, BOB, EVENT, NOW } from './support/rsvp-fakes.js';

function processor(
  overrides: {
    readonly retentionDays?: number;
    readonly deleted?: number;
    readonly settle?: boolean;
  } = {},
) {
  const queues = { add: vi.fn(async () => ({ id: 'job' })) };
  const waitlist = { settleClaim: vi.fn(async () => overrides.settle ?? true) };
  const store = { deleteCheckInsBefore: vi.fn(async () => overrides.deleted ?? 0) };
  const config = {
    get: vi.fn(async () => {
      if (overrides.retentionDays === undefined) throw new Error('no row for that key');
      return overrides.retentionDays;
    }),
  };
  const answers = {
    sweep: vi.fn(async () => ({
      job: 'answer-retention',
      acted: true,
      events: 1,
      rows: 3,
      more: false,
    })),
  };
  const worker = new RsvpQueueProcessor(
    queues as never,
    waitlist as never,
    store as never,
    config as never,
    // P86b's two ticket collaborators; this file exercises neither job name.
    { settle: async () => false, sweepHolds: async () => 0 } as never,
    { payoutDue: async () => false, sweep: async () => 0 } as never,
    // P100d's answer retention, exercised in `registration-forms.test.ts`.
    answers as never,
    // P103a's dues cycle and payouts, exercised in `dues.test.ts`.
    { renew: async () => false, sweep: async () => ({ acted: 0, more: false }) } as never,
    { payoutDue: async () => false } as never,
    // P103b's campaign lifecycle, donation settlement and payouts, exercised in `fundraising.test.ts`.
    { closeDue: async () => false, sweep: async () => ({ acted: 0, more: false }) } as never,
    { settle: async () => false } as never,
    { payoutDue: async () => false } as never,
    // TASK-173's Meetup guest retention, exercised in the meetup integration test.
    { sweep: async () => ({ events: 0, guests: 0, passesCleared: 0 }) } as never,
  );
  return { worker, queues, waitlist, store, config, answers };
}

describe('the rsvp queue', () => {
  it('fails a job name it does not know rather than completing it', async () => {
    const { worker } = processor();
    await expect(
      (worker as unknown as { handle: (job: unknown) => Promise<unknown> }).handle({
        name: 'not-a-job',
        data: {},
      }),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('hands a claim expiry to the service, and reports whether it acted', async () => {
    const { worker, waitlist } = processor({ settle: false });
    const job = { entryId: 'e', eventId: EVENT, offeredAt: NOW.toISOString() };
    await expect(
      (worker as unknown as { handle: (j: unknown) => Promise<{ acted: boolean }> }).handle({
        name: 'waitlist-claim-expiry',
        data: job,
      }),
    ).resolves.toMatchObject({ acted: false });
    expect(waitlist.settleClaim).toHaveBeenCalledWith(job);
  });

  it('hands an answer-retention run to AnswerRetention (P100d)', async () => {
    const { worker, answers } = processor();
    await expect(
      (worker as unknown as { handle: (j: unknown) => Promise<unknown> }).handle({
        name: 'answer-retention',
        data: {},
      }),
    ).resolves.toEqual({ job: 'answer-retention', acted: true, rows: 3, more: false });
    expect(answers.sweep).toHaveBeenCalledTimes(1);
  });

  it('deletes nothing while nobody has set a retention period', async () => {
    const { worker, store } = processor();
    await expect(worker.sweepAttendance(NOW)).resolves.toMatchObject({ rows: 0, more: false });
    expect(store.deleteCheckInsBefore).not.toHaveBeenCalled();
  });

  it('deletes history older than the period, from the caller’s own clock', async () => {
    const { worker, store } = processor({ retentionDays: 30, deleted: 4 });
    await expect(worker.sweepAttendance(NOW)).resolves.toMatchObject({ rows: 4, more: false });
    const [before] = store.deleteCheckInsBefore.mock.calls[0] as unknown as [Date, number];
    expect(before.getTime()).toBe(NOW.getTime() - 30 * 86_400_000);
  });

  it('asks for another pass when it filled a batch', async () => {
    const { worker, queues } = processor({ retentionDays: 30, deleted: 1_000 });
    await expect(worker.sweepAttendance(NOW)).resolves.toMatchObject({ more: true });
    expect(queues.add).toHaveBeenCalledWith('rsvp', 'attendance-retention', { sweep: true });
  });
});

describe('the §40 consoles', () => {
  const names = {
    displayNamesOf: vi.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, 'Name']))),
  };

  it('lists queue entries without a position, and with what the organizer decided', async () => {
    const store = {
      adminWaitlist: vi.fn(async () => ({
        items: [
          {
            id: 'w1',
            eventId: EVENT,
            userId: ALICE,
            status: 'waiting',
            guests: 1,
            priority: true,
            positionOverride: 2,
            joinedAt: NOW,
            offeredAt: null,
            claimExpiresAt: null,
            resolvedAt: null,
          },
        ],
        total: 1,
      })),
    };
    const controller = new AdminWaitlistsController(store as never, names as never);
    const page = await controller.list({ status: ['waiting'] } as never);
    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({ userId: ALICE, priority: true, positionOverride: 2 });
    expect(page.items[0]).not.toHaveProperty('position');
  });

  it('serves QR Check-ins and No-shows from one route, and both when neither is named', async () => {
    const store = { adminAttendance: vi.fn(async () => ({ items: [], total: 0 })) };
    const controller = new AdminAttendanceController(store as never, names as never);

    await controller.list({ status: ['no_show'] } as never);
    expect(store.adminAttendance).toHaveBeenLastCalledWith(
      expect.objectContaining({ statuses: ['no_show'] }),
    );

    await controller.list({} as never);
    expect(store.adminAttendance).toHaveBeenLastCalledWith(
      expect.objectContaining({ statuses: ['checked_in', 'no_show'] }),
    );
  });

  it('drops a row the filter should never have returned rather than inventing one', async () => {
    const store = {
      adminAttendance: vi.fn(async () => ({
        items: [
          {
            eventId: EVENT,
            userId: ALICE,
            attendance: 'checked_in',
            attendanceAt: NOW,
            attendanceMethod: 'qr',
          },
          // The shape the entity's types allow and the query's filter forbids.
          {
            eventId: EVENT,
            userId: BOB,
            attendance: null,
            attendanceAt: null,
            attendanceMethod: null,
          },
        ],
        total: 2,
      })),
    };
    const controller = new AdminAttendanceController(store as never, names as never);
    const page = await controller.list({} as never);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ userId: ALICE, method: 'qr' });
  });
});
