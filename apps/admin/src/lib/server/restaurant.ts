import 'server-only';

/**
 * The restaurant module's explained view (`RST-1`, `REV-3`, feature map §16,
 * §22, §40 · P85e · TASK-085e; the lists and the full view P95 · TASK-095).
 *
 * ## One rules route, four consoles
 *
 * `GET /admin/restaurant/rules` answers everything §40's Restaurants section
 * explains: the booking rules, the waitlist's, and — since P85d — the guest
 * survey's. Surveys (P85e) read it first; Reservations, Waitlists and Kiosks
 * (P95) read it with the three lists below, all under
 * `permission.restaurant.read`.
 *
 * ## Parsed with the contracts schema, not cast
 *
 * `RestaurantRulesView` is an interface rather than a zod schema on the API
 * side, so the shape below is composed from the contract's own pieces —
 * `GuestSurveyTemplateSchema` above all, because that is the one part of the
 * view a console renders field by field rather than printing. A cast would have
 * let a renamed question kind reach the screen as `undefined`, which is P51's
 * rule and the reason `apps/business` was made to parse rather than cast at
 * P84e.
 *
 * P85e narrowed the parse to the survey block while three screens were still
 * to come; P95 built them and made it exact.
 */

import {
  GuestSurveyTemplateSchema,
  GuestTextingRulesSchema,
  KioskSchema,
  OrderingModeSchema,
  ReservationBookingRulesSchema,
  ReservationSchema,
  WaitEstimateRulesSchema,
  WaitlistPartySchema,
  type ReservationStatus,
  type WaitlistStatus,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

/**
 * The survey half of the rules view.
 *
 * Every field is a `survey.*` config row resolved for the request's region, so
 * this is the *effective* answer rather than the catalogue's default — which is
 * the whole point of reading it instead of restating the defaults on the page.
 */
const SurveyRulesSchema = z
  .object({
    template: GuestSurveyTemplateSchema,
    delayMinutes: z.number(),
    expiryHours: z.number(),
    sentimentPromptKey: z.string(),
    summaryPromptKey: z.string(),
    aiTimeoutMs: z.number(),
    summaryWindowDays: z.number(),
    summaryMinResponses: z.number(),
    summaryMinIntervalMinutes: z.number(),
    /** Always `guest_survey`. Read from the API so the screen cannot name a flag the API does not gate on. */
    flagKey: z.literal('guest_survey'),
  })
  .strict();

export type SurveyRules = z.infer<typeof SurveyRulesSchema>;

/**
 * The whole view, parsed exactly since P95: the three consoles that were going
 * to grow it (Reservations, Waitlists, Kiosks) now exist, so a field added to
 * `RestaurantRulesView` without this schema is a console that says "could not
 * be read" rather than one that silently ignores it.
 */
const RestaurantRulesSchema = z
  .object({
    bookingRules: ReservationBookingRulesSchema,
    holdMinutes: z.number(),
    intervalMinutes: z.number(),
    maxPartySize: z.number(),
    reminderOffsetsMinutes: z.array(z.number()),
    noShowGraceMinutes: z.number(),
    partnerProviders: z.array(z.string()),
    waitlist: z
      .object({
        maxParties: z.number(),
        claimWindowMinutes: z.number(),
        statusLinkHours: z.number(),
        estimateRules: WaitEstimateRulesSchema,
        estimatePromptKey: z.string(),
        estimateTimeoutMs: z.number(),
      })
      .strict(),
    survey: SurveyRulesSchema,
    guestManager: z
      .object({
        courseStatuses: z.array(z.string()),
        // P97b: `guest_manager.texting` and `guest_manager.pos_providers`.
        texting: GuestTextingRulesSchema,
        posProviders: z.array(z.string()),
      })
      .strict(),
    // P97b: the full kiosk's rows.
    kiosk: z
      .object({ requestOptions: z.array(z.string()), freeTableHorizonMinutes: z.number() })
      .strict(),
    // P98c · `RST-3`: menus, Menu Vision and the ordering registry.
    menus: z
      .object({
        visionPromptKey: z.string(),
        visionTimeoutMs: z.number(),
        visionImage: z.object({ maxWidth: z.number(), maxBytes: z.number() }).strict(),
        configuredProviders: z.array(z.string()),
        availableProviders: z.array(
          z
            .object({
              key: z.string(),
              modes: z.array(OrderingModeSchema),
              reportsOrders: z.boolean(),
            })
            .strict(),
        ),
        attributionWindowHours: z.number(),
        limits: z.object({ menus: z.number(), sections: z.number(), items: z.number() }).strict(),
        featureKey: z.literal('menu_vision'),
        permission: z.literal('permission.menu.manage'),
        feeStream: z.literal('commission_ordering'),
      })
      .strict(),
    flagKey: z.literal('restaurant'),
    featureKeys: z.tuple([
      z.literal('reservations'),
      z.literal('kiosk'),
      z.literal('guest_manager'),
    ]),
    permission: z.literal('permission.reservation.manage'),
  })
  .strict();

export type RestaurantRules = z.infer<typeof RestaurantRulesSchema>;

export async function restaurantRules(): Promise<ReadResult<RestaurantRules>> {
  const result = await readApi<unknown>('/admin/restaurant/rules');
  if (!result.ok) return result;
  const parsed = RestaurantRulesSchema.safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}

/** The console's page size; the routes allow up to 200. */
export const RESTAURANT_PAGE_SIZE = 50;

function parsedAs<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const value = schema.safeParse(result.data);
  return value.success ? { ok: true, data: value.data } : { ok: false, reason: 'unavailable' };
}

function pageOf<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item), total: z.int().min(0) }).strict();
}

const ReservationPageSchema = pageOf(ReservationSchema);
const WaitlistPageSchema = pageOf(WaitlistPartySchema);
const KioskPageSchema = pageOf(KioskSchema);

/** `GET /admin/restaurant/reservations` — `from`/`to` are an overlap window. */
export async function listReservations(filter: {
  readonly status?: ReservationStatus | undefined;
  readonly businessId?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly offset: number;
}): Promise<ReadResult<z.infer<typeof ReservationPageSchema>>> {
  return parsedAs(
    await readApi<unknown>(
      `/admin/restaurant/reservations${queryString({ ...filter, limit: RESTAURANT_PAGE_SIZE })}`,
    ),
    ReservationPageSchema,
  );
}

export async function listWaitlistParties(filter: {
  readonly status?: WaitlistStatus | undefined;
  readonly businessId?: string | undefined;
  readonly offset: number;
}): Promise<ReadResult<z.infer<typeof WaitlistPageSchema>>> {
  return parsedAs(
    await readApi<unknown>(
      `/admin/restaurant/waitlists${queryString({ ...filter, limit: RESTAURANT_PAGE_SIZE })}`,
    ),
    WaitlistPageSchema,
  );
}

export async function listKiosks(
  offset: number,
): Promise<ReadResult<z.infer<typeof KioskPageSchema>>> {
  return parsedAs(
    await readApi<unknown>(
      `/admin/restaurant/kiosks${queryString({ offset, limit: RESTAURANT_PAGE_SIZE })}`,
    ),
    KioskPageSchema,
  );
}
