/**
 * Settlement rules that need no database (P77 · `CS-8`, `PAY-3`; ADR-085): the
 * pay link and its token, where a notice's link goes, the listener's routing,
 * the queue's dispatch, the reminder arithmetic and the HTTP mapping of every
 * refusal. The money itself runs against PostgreSQL in
 * `test/integration/settlements.integration.test.ts`.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { StripeCallError } from '../../../src/modules/commerce/stripe/stripe.gateway.js';
import {
  SettlementAnnouncer,
  formatSettlementMoney,
} from '../../../src/modules/commerce/settlements/settlement-announcer.js';
import {
  buildPayUrl,
  hashPayToken,
  mintPayToken,
  payPath,
} from '../../../src/modules/commerce/settlements/settlement-pay-token.js';
import { SettlementEventListener } from '../../../src/modules/commerce/settlements/settlement.listener.js';
import { SettlementProcessor } from '../../../src/modules/commerce/settlements/settlement.jobs.js';
import {
  SettlementRejectedError,
  nextReminder,
} from '../../../src/modules/commerce/settlements/settlement.service.js';
import { SettlementScheduler } from '../../../src/modules/commerce/settlements/settlement-scheduler.js';
import { mapSettlementError } from '../../../src/modules/commerce/settlements/settlements.controller.js';
import type {
  SettlementChargeRow,
  SettlementRow,
} from '../../../src/modules/commerce/settlements/settlement.entity.js';
import { FakeConfigStore } from './support/commerce-fakes.js';

const CHARGE = '0b0b0b0b-7777-4777-8777-777777777701';
const EVENT = '0b0b0b0b-7777-4777-8777-777777777702';
const HOUR = 3_600_000;

describe('the pay link', () => {
  it('mints 256 bits as 43 base64url characters and stores only the hash', () => {
    const { token, hash } = mintPayToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(hash).toBe(hashPayToken(token));
    expect(hash).not.toContain(token);
    expect(mintPayToken().token).not.toBe(token);
  });

  it('builds the link from the origin, a charge id and a minted token only', () => {
    const { token } = mintPayToken();
    expect(buildPayUrl('https://jeiger.com', CHARGE, token)).toBe(
      `https://jeiger.com${payPath(CHARGE)}?t=${token}`,
    );
    expect(() => buildPayUrl('https://jeiger.com', 'not-a-uuid', token)).toThrow(TypeError);
    expect(() => buildPayUrl('https://jeiger.com', CHARGE, 'short')).toThrow(TypeError);
    expect(() => buildPayUrl('javascript:alert(1)', CHARGE, token)).toThrow(TypeError);
  });
});

describe('reminders', () => {
  const asked = new Date('2026-10-01T00:00:00Z');
  const payBy = new Date(asked.getTime() + 72 * HOUR);

  it('schedules each reminder from the first ask, and none at or past the window', () => {
    expect(nextReminder(asked, payBy, [24, 60], 0)?.getTime()).toBe(asked.getTime() + 24 * HOUR);
    expect(nextReminder(asked, payBy, [24, 60], 1)?.getTime()).toBe(asked.getTime() + 60 * HOUR);
    expect(nextReminder(asked, payBy, [24, 60], 2)).toBeNull();
    expect(nextReminder(asked, payBy, [72], 0)).toBeNull();
  });
});

describe('money in a message', () => {
  it('formats minor units exactly, whatever the currency’s digits', () => {
    expect(formatSettlementMoney(4_800, 'GBP')).toBe('£48.00');
    expect(formatSettlementMoney(1_005, 'USD')).toBe('$10.05');
    expect(formatSettlementMoney(5_000, 'JPY')).toBe('¥5,000');
  });
});

const announcedSettlement = {
  id: 's1',
  eventId: EVENT,
  currency: 'GBP',
  decidedByRps: false,
} as unknown as SettlementRow;
const charge = (over: Partial<SettlementChargeRow>) =>
  ({
    id: CHARGE,
    amount: '2700',
    payerUserId: null,
    participantId: 'p1',
    attempts: 0,
    remindersSent: 0,
    payBy: new Date(Date.now() + 72 * HOUR),
    ...over,
  }) as SettlementChargeRow;

const harness = (contact: { email: string | null; phone: string | null }) => {
  const sent: {
    templateKey: string;
    recipients: unknown[];
    variables: Record<string, unknown>;
  }[] = [];
  const announcer = new SettlementAnnouncer(
    { trigger: async (trigger: never) => void sent.push(trigger) } as never,
    { publish: async () => ({}) } as never,
    new FakeConfigStore() as never,
    {
      contactsFor: async (_eventId: string, ids: readonly string[]) =>
        ids.map((participantId) => ({ participantId, ...contact })),
    } as never,
  );
  return { announcer, sent };
};

describe('the announcer', () => {
  it('puts the link in a message to an address, never in one to an account', async () => {
    const { token } = mintPayToken();
    const byEmail = harness({ email: 'guest@example.test', phone: null });
    await byEmail.announcer.paymentDue({
      settlement: announcedSettlement,
      charge: charge({}),
      eventTitle: 'Dinner',
      token,
      declined: false,
      now: new Date(),
    });
    expect(byEmail.sent[0]?.recipients).toEqual([{ email: 'guest@example.test' }]);
    expect(byEmail.sent[0]?.variables['payUrl']).toContain(`t=${token}`);
    expect(byEmail.sent[0]?.variables['hoursLeft']).toBe(72);

    const byAccount = harness({ email: 'x@example.test', phone: null });
    await byAccount.announcer.paymentDue({
      settlement: announcedSettlement,
      charge: charge({ payerUserId: 'u1' }),
      eventTitle: 'Dinner',
      token,
      declined: true,
      now: new Date(),
    });
    expect(byAccount.sent[0]?.recipients).toEqual([{ userId: 'u1' }]);
    expect(byAccount.sent[0]?.variables).toMatchObject({ payUrl: '', declined: 'yes' });
  });

  it('texts the link to a number, and sends no receipt by text', async () => {
    const { token } = mintPayToken();
    const byPhone = harness({ email: null, phone: '+447700900123' });
    await byPhone.announcer.paymentDue({
      settlement: announcedSettlement,
      charge: charge({}),
      eventTitle: null,
      token,
      declined: false,
      now: new Date(),
    });
    expect(byPhone.sent[0]?.recipients).toEqual([{ phone: '+447700900123' }]);
    await byPhone.announcer.charged({
      settlement: announcedSettlement,
      charge: charge({}),
      eventTitle: null,
    });
    expect(byPhone.sent).toHaveLength(1);
  });
});

describe('the listener', () => {
  const calls: string[] = [];
  const listener = new SettlementEventListener(
    {
      open: async (id: string) => void calls.push(`open:${id}`),
      eventRescheduled: async (id: string) => void calls.push(`move:${id}`),
    } as never,
    {
      eventCancelled: async () => {
        throw new Error('the database blinked');
      },
    } as never,
  );
  const envelope = (name: string, payload: Record<string, unknown> = {}) =>
    ({ id: 'e', name, subject: { type: 'event', id: EVENT }, payload }) as never;

  it('opens on confirmation, moves only on a schedule change, and survives a failed cancel', async () => {
    await listener.onConfirmed(envelope('event.confirmed'));
    await listener.onUpdated(envelope('event.updated', { change: 'details' }));
    await listener.onUpdated(envelope('event.updated', { change: 'schedule' }));
    await expect(listener.onCancelled(envelope('event.cancelled'))).resolves.toBeUndefined();
    expect(calls).toEqual([`open:${EVENT}`, `move:${EVENT}`]);
  });

  it('rethrows a failed opening so the confirmation is redelivered', async () => {
    const failing = new SettlementEventListener(
      { open: async () => Promise.reject(new Error('down')) } as never,
      {} as never,
    );
    await expect(failing.onConfirmed(envelope('event.confirmed'))).rejects.toThrow('down');
  });
});

describe('the queue', () => {
  it('schedules each instant once, delayed to it, and dispatches by job name', async () => {
    const added: { name: string; delay: number; key?: string }[] = [];
    const queues = {
      add: async (
        _q: string,
        name: string,
        _data: unknown,
        options: { delay: number; idempotencyKey: string },
      ) => void added.push({ name, delay: options.delay, key: options.idempotencyKey }),
    };
    const scheduler = new SettlementScheduler(queues as never);
    const now = new Date('2026-10-01T00:00:00Z');
    await scheduler.charge('s1', new Date(now.getTime() + 48 * HOUR), now);
    await scheduler.payout('s1', new Date(now.getTime() - HOUR), now);
    expect(added).toEqual([
      {
        name: 'settlement-charge',
        delay: 48 * HOUR,
        key: `settlement-charge:s1:${now.getTime() + 48 * HOUR}`,
      },
      { name: 'settlement-payout', delay: 0, key: `settlement-payout:s1:${now.getTime() - HOUR}` },
    ]);

    const ran: string[] = [];
    const processor = new SettlementProcessor(
      queues as never,
      {
        chargeDue: async (id: string, due: number) => void ran.push(`charge:${id}:${due}`),
        sweep: async () => 0,
      } as never,
      {
        payoutDue: async (id: string) => void ran.push(`payout:${id}`),
        sweep: async () => 0,
      } as never,
      new FakeConfigStore() as never,
    );
    const handle = (job: unknown) =>
      (processor as unknown as { handle: (job: unknown) => Promise<unknown> }).handle(job);
    await handle({ name: 'settlement-charge', data: { settlementId: 's1', dueAt: 5 } });
    await handle({ name: 'settlement-payout', data: { settlementId: 's1', dueAt: 6 } });
    expect(await handle({ name: 'settlement-sweep', data: undefined })).toEqual({
      touched: 0,
      more: false,
    });
    await expect(handle({ name: 'settlement-bogus', data: undefined })).rejects.toThrow(
      /unknown job name/u,
    );
    await expect(handle({ name: 'settlement-charge', data: undefined })).rejects.toThrow(
      /carries no settlement/u,
    );
    expect(ran).toEqual(['charge:s1:5', 'payout:s1']);
  });
});

describe('every refusal maps to the status a client acts on', () => {
  it.each([
    ['not_found', NotFoundException],
    ['closed', GoneException],
    ['already_paid', ConflictException],
    ['not_payable_yet', ConflictException],
    ['not_allowed', ConflictException],
    ['disputed', ConflictException],
    ['payments_frozen', ForbiddenException],
    ['not_configured', ServiceUnavailableException],
  ] as const)('%s', (reason, type) => {
    const mapped = mapSettlementError(new SettlementRejectedError(reason, 'x'));
    expect(mapped).toBeInstanceOf(type);
    expect((mapped as { getResponse: () => unknown }).getResponse()).toMatchObject({ reason });
  });

  it('answers a provider failure 503, and passes anything else through', () => {
    expect(mapSettlementError(new StripeCallError('x', 'y'))).toBeInstanceOf(
      ServiceUnavailableException,
    );
    const other = new BadRequestException('x');
    expect(mapSettlementError(other)).toBe(other);
  });
});
