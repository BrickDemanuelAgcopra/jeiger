/**
 * TASK-130a · the event forms' zod refusals say one sentence per box.
 *
 * `fromZodWorded` replaces zod's built-in messages ("Too small: expected number
 * to be >=1") with the box's sentence from `lib/event-form-sentences.ts`, and
 * keeps a refinement's own sentence. The maps are checked against the real
 * schemas — a key the schema never reports would be a sentence nobody reads —
 * and each action that uses one is called for real, with only the API mocked.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AdEventBoostPurchaseSchema,
  RsvpSettingsWriteSchema,
  TicketPromoInputSchema,
  TicketTierInputSchema,
} from '@jeiger/contracts';

const apiFetch = vi.fn();

vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/csrf', async () => {
  class CsrfError extends Error {}
  return {
    CSRF_FIELD: 'csrf',
    CsrfError,
    assertSameOrigin: async () => undefined,
    assertCsrf: async () => undefined,
  };
});
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const { fromZodWorded } = await import('@/actions/action-result');
const { BOOST_SENTENCES, RSVP_SETTINGS_SENTENCES, TICKET_PROMO_SENTENCES, TICKET_TIER_SENTENCES } =
  await import('@/lib/event-form-sentences');
const { saveTicketPromo, saveTicketTier } = await import('@/actions/ticket.actions');
const { saveRsvpSettings } = await import('@/actions/attendance.actions');
const { buyBoost } = await import('@/actions/boost.actions');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const PACKAGE = 'c3b2a1f0-9e8d-4c7b-a6f5-0e1d2c3b4a59';

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'x');
  data.set('eventId', EVENT);
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

function messageFor(
  result: { ok: boolean; fieldErrors?: readonly { path: string; message: string }[] },
  path: string,
): string | undefined {
  return result.fieldErrors?.find((error) => error.path === path)?.message;
}

beforeEach(() => apiFetch.mockReset());

describe('fromZodWorded', () => {
  it('replaces a built-in check with the box’s sentence and keeps a refinement’s', () => {
    const parsed = TicketTierInputSchema.safeParse({
      name: '',
      priceMinor: 500,
      earlyBirdPriceMinor: 900,
      earlyBirdUntil: '2026-11-01T00:00:00.000Z',
      quantity: 0,
    });
    if (parsed.success) throw new Error('should refuse');
    const result = fromZodWorded(
      parsed.error,
      'That tier could not be saved.',
      TICKET_TIER_SENTENCES,
    );

    expect(result.code).toBe('validation_failed');
    expect(messageFor(result, 'name')).toBe(TICKET_TIER_SENTENCES['name']);
    expect(messageFor(result, 'quantity')).toBe(TICKET_TIER_SENTENCES['quantity']);
    // The schema's own sentence for a cross-box rule stays.
    expect(messageFor(result, 'earlyBirdPriceMinor')).toBe(
      'An early-bird price cannot be higher than the standard price.',
    );
  });

  it('leaves a path the map does not name to zod', () => {
    const parsed = TicketTierInputSchema.safeParse({ name: 'A', priceMinor: 0, position: -1 });
    if (parsed.success) throw new Error('should refuse');
    const result = fromZodWorded(parsed.error, 'x', TICKET_TIER_SENTENCES);
    expect(messageFor(result, 'position')).toBe(parsed.error.issues[0]?.message);
  });

  /*
   * Each map's keys are paths its schema really reports: a box typed wrong
   * produces an issue on exactly that path. A key nothing reports would be a
   * sentence no person ever reads, and a renamed field would silently drop
   * back to zod's words.
   */
  it.each([
    [
      'ticket tier',
      TICKET_TIER_SENTENCES,
      TicketTierInputSchema,
      {
        name: '',
        description: 'x'.repeat(2_001),
        priceMinor: -1,
        quantity: 0,
        earlyBirdPriceMinor: -1,
        earlyBirdUntil: 'soon',
        salesStartAt: 'soon',
        salesEndAt: 'later',
        maxPerOrder: 0,
      },
    ],
    [
      'ticket promo',
      TICKET_PROMO_SENTENCES,
      TicketPromoInputSchema,
      {
        code: 'no',
        kind: 'fixed',
        value: 0,
        maxRedemptions: 0,
        maxPerUser: 0,
        expiresAt: 'soon',
      },
    ],
    [
      'RSVP settings',
      RSVP_SETTINGS_SENTENCES,
      RsvpSettingsWriteSchema,
      {
        capacity: 0,
        maxGuests: -1,
        opensAt: 'soon',
        closesAt: 'later',
      },
    ],
    [
      'boost',
      BOOST_SENTENCES,
      AdEventBoostPurchaseSchema,
      {
        packageId: PACKAGE,
        eventId: EVENT,
        creative: { headline: '', body: 'x'.repeat(141), cta: 'learn_more' },
      },
    ],
  ] as const)(
    'the %s map names only paths its schema reports',
    (_name, sentences, schema, input) => {
      const parsed = schema.safeParse(input);
      if (parsed.success) throw new Error('should refuse');
      const reported = new Set(parsed.error.issues.map((issue) => issue.path.join('.')));
      for (const path of Object.keys(sentences)) expect(reported).toContain(path);
    },
  );
});

describe('the actions say the sentence beside the box', () => {
  it('saveTicketTier: a quantity of 0', async () => {
    const result = await saveTicketTier(
      undefined,
      form({ name: 'General', price: '25', quantity: '0', maxPerOrder: '10' }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(messageFor(result, 'quantity')).toBe(TICKET_TIER_SENTENCES['quantity']);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('saveTicketPromo: a code with a space in it', async () => {
    const result = await saveTicketPromo(
      undefined,
      form({ code: 'NO SPACE', kind: 'pct', value: '10', maxPerUser: '1' }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(messageFor(result, 'code')).toBe(TICKET_PROMO_SENTENCES['code']);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('saveRsvpSettings: a capacity of 0', async () => {
    const result = await saveRsvpSettings(undefined, form({ capacity: '0', maxGuests: '0' }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(messageFor(result, 'capacity')).toBe(RSVP_SETTINGS_SENTENCES['capacity']);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('buyBoost: a headline over the limit', async () => {
    const result = await buyBoost(
      undefined,
      form({
        packageId: PACKAGE,
        idempotencyKey: '0b6f4a8e-5d4c-4b3a-9f2e-1d0c9b8a7f6e',
        headline: 'x'.repeat(61),
        cta: 'learn_more',
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(messageFor(result, 'creative.headline')).toBe(BOOST_SENTENCES['creative.headline']);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
