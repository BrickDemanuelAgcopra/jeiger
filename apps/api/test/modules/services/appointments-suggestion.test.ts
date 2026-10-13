/**
 * Appointments and the service suggestion (P80 · `SVC-1`; feature map §21 rows
 * 1 and 5; ADR-088 §5–6).
 *
 * Appointments: the provider registry answers what can be booked; a request
 * holds its slot, the same pure rule that laid the slots refuses a taken one,
 * booking re-asks `can('raq')` at the act, and deciding is never gated.
 * Suggestion: a model when one answers in time, the taxonomy otherwise, and
 * only categories open to Request a Quote either way.
 */

import { describe, expect, it } from 'vitest';
import { appointmentPath } from '@jeiger/contracts';

import { AiRefusedError } from '../../../src/modules/ai/ai.port.js';
import { ServicesRejectedError } from '../../../src/modules/services/services.errors.js';
import { ServiceSuggestionService } from '../../../src/modules/services/suggest/service-suggestion.service.js';
import { fakeConfig } from './support/services-fakes.js';
import { servicesHarness } from './support/services-harness.js';

async function rejection(work: Promise<unknown>): Promise<ServicesRejectedError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof ServicesRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

/** Every weekday 09:00–17:00 in London, 60-minute slots. */
function calendarBusiness(h: ReturnType<typeof servicesHarness>) {
  const business = h.business();
  const windows = Object.fromEntries(
    ['1', '2', '3', '4', '5'].map((day) => [day, [{ opens: '09:00', closes: '17:00' }]]),
  );
  h.store.accept(business.businessId, { appointmentMode: 'jeiger', slotMinutes: 60, windows });
  return business;
}

describe('appointment options', () => {
  it('answers the booking link for a business that books elsewhere, and nothing while off', async () => {
    const h = servicesHarness();
    const linked = h.business();
    h.store.accept(linked.businessId, {
      appointmentMode: 'booking_url',
      bookingUrl: 'https://book.example/x',
    });
    expect(await h.appointments.options(linked.businessId, {})).toEqual({
      mode: 'booking_url',
      bookingUrl: 'https://book.example/x',
      slotMinutes: null,
      timezone: null,
      slots: [],
    });
    const off = h.business();
    expect((await h.appointments.options(off.businessId, {})).mode).toBe('off');
  });

  it('lays JEIGER’s slots in the business’s zone and leaves held ones out', async () => {
    const h = servicesHarness();
    const business = calendarBusiness(h);
    const options = await h.appointments.options(business.businessId, {});
    expect(options).toMatchObject({ mode: 'jeiger', slotMinutes: 60, timezone: 'Europe/London' });
    expect(options.slots.length).toBeGreaterThan(0);

    const first = options.slots[0]!;
    await h.appointments.request(h.consumerId, business.businessId, { startsAt: first }, {});
    const after = await h.appointments.options(business.businessId, {});
    expect(after.slots).not.toContain(first);
  });

  it('offers nothing bookable when the business may no longer take work', async () => {
    const h = servicesHarness();
    const business = calendarBusiness(h);
    h.resolver.denied.set(business.ownerUserId!, { allowed: false, reason: 'plan' });
    expect((await h.appointments.options(business.businessId, {})).mode).toBe('off');
  });
});

describe('an appointment request', () => {
  it('holds the slot: a second request for it is refused as taken', async () => {
    const h = servicesHarness();
    const business = calendarBusiness(h);
    const [slot] = (await h.appointments.options(business.businessId, {})).slots;
    const booked = await h.appointments.request(
      h.consumerId,
      business.businessId,
      { startsAt: slot, note: 'Side gate' },
      {},
    );
    expect(booked).toMatchObject({ status: 'requested', startsAt: slot, note: 'Side gate' });
    expect(Date.parse(booked.endsAt) - Date.parse(booked.startsAt)).toBe(3_600_000);
    expect(h.notifications.sent.map((n) => n.templateKey)).toContain(
      'business.appointment_requested',
    );

    const again = await rejection(
      h.appointments.request('another-person', business.businessId, { startsAt: slot }, {}),
    );
    expect(again.reason).toBe('slot_refused');
    expect(again.details).toEqual({ slot: 'taken' });
  });

  it('refuses a time that is not one of the business’s slots, too soon, or off-calendar', async () => {
    const h = servicesHarness();
    const business = calendarBusiness(h);
    // Half-way between two consecutive offered slots: inside the window, on no
    // slot. The first slot + 30 min was the old choice, and when the first slot
    // is the day's last (15:00Z = 16:00 in the business's zone, as at 13:26Z)
    // that half hour runs past closing and is refused `not_in_window` instead.
    const { slots } = await h.appointments.options(business.businessId, {});
    const at = slots.findIndex(
      (slot, i) => Date.parse(slots[i + 1] ?? '') - Date.parse(slot) === 60 * 60_000,
    );
    expect(at).toBeGreaterThanOrEqual(0);
    const misaligned = new Date(Date.parse(slots[at]!) + 30 * 60_000).toISOString();
    expect(
      (
        await rejection(
          h.appointments.request(h.consumerId, business.businessId, { startsAt: misaligned }, {}),
        )
      ).details,
    ).toEqual({ slot: 'misaligned' });
    expect(
      (
        await rejection(
          h.appointments.request(
            h.consumerId,
            business.businessId,
            { startsAt: new Date().toISOString() },
            {},
          ),
        )
      ).details,
    ).toEqual({ slot: 'too_soon' });
  });

  it('is refused for a business that books elsewhere, pointing at its link', async () => {
    const h = servicesHarness();
    const business = h.business();
    h.store.accept(business.businessId, {
      appointmentMode: 'booking_url',
      bookingUrl: 'https://book.example/x',
    });
    const error = await rejection(
      h.appointments.request(
        h.consumerId,
        business.businessId,
        { startsAt: new Date().toISOString() },
        {},
      ),
    );
    expect(error.reason).toBe('appointments_off');
    expect(error.details).toEqual({ bookingUrl: 'https://book.example/x' });
  });

  it('re-asks can(raq) at the act, and refuses a member booking their own business', async () => {
    const h = servicesHarness();
    const business = calendarBusiness(h);
    const [slot] = (await h.appointments.options(business.businessId, {})).slots;
    h.rbac.members.add(`${h.consumerId}:${business.businessId}`);
    expect(
      (
        await rejection(
          h.appointments.request(h.consumerId, business.businessId, { startsAt: slot }, {}),
        )
      ).reason,
    ).toBe('not_eligible');
    h.resolver.denied.set(business.ownerUserId!, { allowed: false, reason: 'flag' });
    expect(
      (
        await rejection(
          h.appointments.request('someone', business.businessId, { startsAt: slot }, {}),
        )
      ).reason,
    ).toBe('not_eligible');
  });

  it('is decided by the business and cancelled by the customer, each side told', async () => {
    const h = servicesHarness();
    const business = calendarBusiness(h);
    const [slot] = (await h.appointments.options(business.businessId, {})).slots;
    const requested = await h.appointments.request(
      h.consumerId,
      business.businessId,
      { startsAt: slot },
      {},
    );

    // Even with the plan gone: an appointment already requested can always be answered.
    h.resolver.denied.set(business.ownerUserId!, { allowed: false, reason: 'plan' });
    const confirmed = await h.appointments.decide(
      business.businessId,
      requested.id,
      'confirm',
      'member',
    );
    expect(confirmed.status).toBe('confirmed');
    const toCustomer = h.notifications.sent.filter(
      (n) => n.templateKey === 'business.appointment_update',
    );
    expect(toCustomer.at(-1)?.recipients).toEqual([{ userId: h.consumerId }]);

    expect(
      (
        await rejection(
          h.appointments.decide(business.businessId, requested.id, 'decline', 'member'),
        )
      ).reason,
    ).toBe('invalid_transition');
    expect((await rejection(h.appointments.cancelOwn('someone-else', requested.id))).reason).toBe(
      'not_found',
    );
    const cancelled = await h.appointments.cancelOwn(h.consumerId, requested.id);
    expect(cancelled.status).toBe('cancelled');
    // TASK-094c: the page the customer's email links to reads one appointment,
    // and another person's is the same answer as none.
    expect((await h.appointments.getOwn(h.consumerId, requested.id)).status).toBe('cancelled');
    expect((await rejection(h.appointments.getOwn('someone-else', requested.id))).reason).toBe(
      'not_found',
    );
    expect(toCustomer.at(-1)?.variables['appointmentUrl']).toMatch(
      new RegExp(`${appointmentPath(requested.id)}$`, 'u'),
    );
    const toTeam = h.notifications.sent.findLast(
      (n) => n.templateKey === 'business.appointment_update',
    );
    expect(toTeam?.recipients).toEqual([{ userId: 'team-member' }]);
  });
});

describe('service suggestion', () => {
  const categories = [
    { id: 'c-paint', name: 'Painters', synonyms: ['decorator'] },
    { id: 'c-plumb', name: 'Plumbers', synonyms: ['boiler repair'] },
    { id: 'c-closed', name: 'Movers', synonyms: ['removals'] },
  ];
  const categoryService = { list: async () => categories };
  const modes = {
    eligible: async (_key: string, context: { categoryIds?: readonly string[] }) => ({
      eligible: !(context.categoryIds ?? []).includes('c-closed'),
    }),
  };

  function suggestion(ai: Record<string, unknown>, timeoutMs = 50) {
    return new ServiceSuggestionService(
      ai as never,
      categoryService as never,
      modes as never,
      fakeConfig({ 'services.suggest_timeout_ms': timeoutMs }) as never,
    );
  }

  it('answers from the taxonomy when AI is off, and never offers a category closed to Request a Quote', async () => {
    const service = suggestion({ isEnabled: async () => false });
    expect(await service.suggest('boiler repair and removals please', { userId: 'u' })).toEqual({
      suggestions: [{ categoryId: 'c-plumb', name: 'Plumbers', confidence: 1, source: 'taxonomy' }],
      aiAvailable: false,
    });
  });

  it('answers from the model when it names offered categories in time', async () => {
    const asked: unknown[] = [];
    const service = suggestion({
      isEnabled: async () => true,
      run: async (key: string, variables: Record<string, string>) => {
        asked.push({ key, variables });
        return {
          text: '{"suggestions":[{"categoryId":"c-paint","confidence":0.9},{"categoryId":"c-closed","confidence":0.8}]}',
        };
      },
    });
    const answer = await service.suggest('walls need doing', { userId: 'u' });
    expect(answer).toEqual({
      suggestions: [{ categoryId: 'c-paint', name: 'Painters', confidence: 0.9, source: 'ai' }],
      aiAvailable: true,
    });
    expect(asked).toMatchObject([{ key: 'services.suggest' }]);
    // The closed category was never offered to the model either.
    expect(JSON.stringify(asked)).not.toContain('c-closed');
  });

  it('falls back to the taxonomy on a refusal, prose or a model that does not answer in time', async () => {
    const refused = suggestion({
      isEnabled: async () => true,
      run: async () => {
        throw new AiRefusedError('unknown_prompt', 'no such prompt');
      },
    });
    expect((await refused.suggest('a decorator', { userId: 'u' })).suggestions[0]).toMatchObject({
      categoryId: 'c-paint',
      source: 'taxonomy',
    });

    const prose = suggestion({
      isEnabled: async () => true,
      run: async () => ({ text: 'Probably painters.' }),
    });
    expect(await prose.suggest('a decorator', { userId: 'u' })).toMatchObject({
      aiAvailable: true,
    });
    expect((await prose.suggest('a decorator', { userId: 'u' })).suggestions[0]?.source).toBe(
      'taxonomy',
    );

    const slow = suggestion(
      {
        isEnabled: async () => true,
        run: () => new Promise((resolve) => setTimeout(() => resolve({ text: '{}' }), 500)),
      },
      20,
    );
    expect(await slow.suggest('a decorator', { userId: 'u' })).toMatchObject({
      aiAvailable: false,
    });
  });
});
