/** TASK-264 (`EVT-24`, q1486): a cancelled paid Meetup refunds its buyers. */
import { describe, expect, it, vi } from 'vitest';

import { TicketCancelListener } from '../../../src/modules/rsvp/tickets/ticket-cancel.listener.js';

const EVENT = 'eeeeeeee-0000-4000-8000-00000000f101';
const HOST = 'aaaaaaaa-0000-4000-8000-00000000f101';

function harness(facts: Record<string, unknown> | undefined) {
  const orders = { refundEvent: vi.fn(async () => 1) };
  const events = { factsFor: vi.fn(async () => facts) };
  const listener = new TicketCancelListener(orders as never, events as never);
  const envelope = { subject: { type: 'event', id: EVENT } } as never;
  return { orders, listener, envelope };
}

const meetup = { type: 'meetup', status: 'cancelled', isPaid: true, organizerUserId: HOST };

describe('TicketCancelListener', () => {
  it('refunds a cancelled paid Meetup', async () => {
    const h = harness(meetup);
    await h.listener.onCancelled(h.envelope);
    expect(h.orders.refundEvent).toHaveBeenCalledWith(EVENT, HOST);
  });

  it.each([
    ['a free Meetup', { ...meetup, isPaid: false }],
    ['a ticketed kind (the organizer decides)', { ...meetup, type: 'standard' }],
    ['a Meetup that is not cancelled', { ...meetup, status: 'published' }],
    ['an event that is gone', undefined],
  ])('leaves %s alone', async (_name, facts) => {
    const h = harness(facts);
    await h.listener.onCancelled(h.envelope);
    expect(h.orders.refundEvent).not.toHaveBeenCalled();
  });

  it('rethrows so the delivery is retried', async () => {
    const h = harness(meetup);
    h.orders.refundEvent.mockRejectedValueOnce(new Error('could not refund 1 order(s)'));
    await expect(h.listener.onCancelled(h.envelope)).rejects.toThrow(/could not refund/);
  });
});
