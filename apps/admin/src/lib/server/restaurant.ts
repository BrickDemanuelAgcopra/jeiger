import 'server-only';

/**
 * The restaurant module's explained view (`RST-1`, `REV-3`, feature map §16,
 * §22, §40 · P85e · TASK-085e).
 *
 * ## One route, and this console reads only part of it
 *
 * `GET /admin/restaurant/rules` answers everything §40's Restaurants section
 * explains: the booking rules, the waitlist's, and — since P85d — the guest
 * survey's. Reservations, Waitlists and Kiosks are TASK-095's consoles and will
 * read the same route; this module exists now because **Surveys** is P85e's and
 * a screen with no read is a screen with nothing to say.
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
 * The parse is **narrowed to the survey block**: this console does not render
 * the booking rules, and a strict schema over a view three future screens will
 * grow would fail the moment one of them added a field. What it does parse, it
 * parses exactly.
 */

import { GuestSurveyTemplateSchema } from '@jeiger/contracts';
import { z } from 'zod';

import { readApi, type ReadResult } from '@/lib/server/read';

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

/** `.loose()` on the outer object: three later consoles will add fields to it. */
const RestaurantRulesSchema = z.object({ survey: SurveyRulesSchema }).loose();

export type RestaurantRules = z.infer<typeof RestaurantRulesSchema>;

export async function restaurantRules(): Promise<ReadResult<RestaurantRules>> {
  const result = await readApi<unknown>('/admin/restaurant/rules');
  if (!result.ok) return result;
  const parsed = RestaurantRulesSchema.safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}
