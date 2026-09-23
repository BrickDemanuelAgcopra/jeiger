import 'server-only';

/**
 * The guest experience survey, as a venue reads it (`REV-3`, feature map §16
 * row 8; P85d's API, ADR-102).
 *
 * ## Two reads, and no writes at all
 *
 * §16 row 8's Business column is **"View dashboard"** and nothing else. There
 * is no per-venue template editor, no custom question and no queue, because
 * every decision a survey carries belongs to the guest holding the link — so
 * this app has no survey Server Action and `src/actions/` is untouched. The
 * questions are the `survey.template` config row, edited in Central Settings
 * and explained at `/admin/restaurant/rules`.
 *
 * ## Both are `permission.reservation.manage`, and no plan
 *
 * §29's matrix sells no tier of a survey, so the routes carry no
 * `@Requires()`. The capability is the `guest_survey` flag, asked **inside**
 * the service — which is why a venue whose deployment has it off gets a 403
 * `disabled` here rather than an empty dashboard, and the page says so.
 *
 * ## Parsed, never cast
 *
 * `BusinessSurveyDashboardSchema` and `BusinessSurveyResponseSchema` are the
 * contracts' own, and this console is their first reader. P51's rule, and its
 * fifth sighting was one prompt ago: a `.strict()` shape nothing parses with
 * has already drifted, and a read that degrades to a notice never throws.
 */

import {
  BusinessSurveyDashboardSchema,
  BusinessSurveyResponseSchema,
  type BusinessSurveyDashboard,
  type BusinessSurveyResponse,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

/** The API's own default, restated so a caller sees what it gets. */
const DEFAULT_LIMIT = 50;

const base = (businessId: string): string =>
  `/businesses/${encodeURIComponent(businessId)}/surveys`;

async function parsed<T>(path: string, schema: z.ZodType<T>): Promise<ReadResult<T>> {
  const result = await readApi<unknown>(path);
  if (!result.ok) return result;
  const checked = schema.safeParse(result.data);
  return checked.success ? { ok: true, data: checked.data } : { ok: false, reason: 'unavailable' };
}

export interface SurveyPage {
  readonly items: readonly BusinessSurveyResponse[];
  readonly total: number;
}

const SurveyPageSchema = z
  .object({ items: z.array(BusinessSurveyResponseSchema), total: z.int().min(0) })
  .strict();

/** The figures over `survey.summary_window_days`, plus the written summary. */
export async function surveyDashboard(
  businessId: string,
): Promise<ReadResult<BusinessSurveyDashboard>> {
  return parsed(`${base(businessId)}/summary`, BusinessSurveyDashboardSchema);
}

/** The surveys themselves, newest first. `answered` narrows to the ones somebody filled in. */
export async function surveyResponses(
  businessId: string,
  filter: {
    readonly answered?: boolean | undefined;
    readonly limit?: number;
    readonly offset?: number;
  } = {},
): Promise<ReadResult<SurveyPage>> {
  const query = queryString({
    // Only when narrowing: the route's default is every survey sent, and
    // `answered=false` is not a filter it offers.
    answered: filter.answered === true ? 'true' : undefined,
    limit: filter.limit ?? DEFAULT_LIMIT,
    offset: filter.offset ?? 0,
  });
  return parsed(`${base(businessId)}${query}`, SurveyPageSchema);
}
