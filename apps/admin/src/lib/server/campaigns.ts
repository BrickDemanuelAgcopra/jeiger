import 'server-only';

/**
 * Notifications ▸ Campaigns' reads over P90d's `/admin/campaigns` (P90e ·
 * TASK-090e; ADR-117).
 *
 * Every answer is parsed with the contracts wire schema — a `.strict()` schema
 * nothing parses with has already drifted (P51, P85e). The places come from the
 * **public** vocabulary (`GET /geo/locations`) rather than `/admin/locations`,
 * which asks `permission.location.read` that an operator who may read
 * campaigns need not hold (P88f's `officialEventCities`).
 */

import {
  LocationSchema,
  MarketingAudiencePreviewSchema,
  MarketingCampaignListSchema,
  MarketingCampaignRulesSchema,
  MarketingCampaignSchema,
  marketingAudienceQuery,
  type MarketingAudience,
  type MarketingAudiencePreview,
  type MarketingCampaign,
  type MarketingCampaignList,
  type MarketingCampaignRules,
} from '@jeiger/contracts';
import { z } from 'zod';

import { CAMPAIGN_PAGE_SIZE } from '@/lib/campaigns';
import { queryString, readApi, type ReadResult } from '@/lib/server/read';

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const outcome = schema.safeParse(result.data);
  return outcome.success ? { ok: true, data: outcome.data } : { ok: false, reason: 'unavailable' };
}

export async function campaignRules(): Promise<ReadResult<MarketingCampaignRules>> {
  return parsed(await readApi<unknown>('/admin/campaigns/rules'), MarketingCampaignRulesSchema);
}

export async function campaignList(
  offset: number,
  limit: number = CAMPAIGN_PAGE_SIZE,
): Promise<ReadResult<MarketingCampaignList>> {
  return parsed(
    await readApi<unknown>(`/admin/campaigns${queryString({ limit, offset })}`),
    MarketingCampaignListSchema,
  );
}

export async function campaignDetail(campaignId: string): Promise<ReadResult<MarketingCampaign>> {
  return parsed(
    await readApi<unknown>(`/admin/campaigns/${encodeURIComponent(campaignId)}`),
    MarketingCampaignSchema,
  );
}

/** How many accounts in a place opted in now — a count, never a list. */
export async function campaignAudience(
  audience: MarketingAudience,
): Promise<ReadResult<MarketingAudiencePreview>> {
  return parsed(
    await readApi<unknown>(`/admin/campaigns/audience${marketingAudienceQuery(audience)}`),
    MarketingAudiencePreviewSchema,
  );
}

/** `GET /geo/locations`' page ceiling. */
const GEO_PAGE = 100;
/** Pages of countries read at most: 300 is more than there are. */
const COUNTRY_PAGES = 3;

const LocationPageSchema = z.object({ items: z.array(LocationSchema), total: z.int().min(0) });

export interface PlaceOption {
  readonly id: string;
  readonly name: string;
  /** The country's ISO code; `null` for a country row without one (it cannot be targeted). */
  readonly code: string | null;
  /** The slug, so two cities that share a name can be told apart in a list. */
  readonly slug: string;
}

/**
 * Every country, for the audience select. A country row without an ISO code
 * cannot be addressed by one (`MarketingAudienceSchema` takes a code), so it is
 * left out; its cities are still found by the city search.
 */
export async function campaignCountries(): Promise<ReadResult<readonly PlaceOption[]>> {
  const countries: PlaceOption[] = [];
  for (let page = 0; page < COUNTRY_PAGES; page += 1) {
    const path = `/geo/locations${queryString({ roots: 'true', limit: GEO_PAGE, offset: page * GEO_PAGE })}`;
    // oxlint-disable-next-line no-await-in-loop -- each page's total decides whether there is a next.
    const answer = await readApi<unknown>(path);
    const result = parsed(answer, LocationPageSchema);
    if (!result.ok) return result;
    for (const location of result.data.items) {
      if (location.code !== null) {
        countries.push({
          id: location.id,
          name: location.name,
          code: location.code,
          slug: location.slug,
        });
      }
    }
    if ((page + 1) * GEO_PAGE >= result.data.total) break;
  }
  return { ok: true, data: countries.toSorted((a, b) => a.name.localeCompare(b.name)) };
}

/** Cities whose name starts with `q` (the geo list's case-insensitive prefix match). */
export async function campaignCities(
  q: string,
): Promise<ReadResult<{ readonly cities: readonly PlaceOption[]; readonly total: number }>> {
  const result = parsed(
    await readApi<unknown>(`/geo/locations${queryString({ kind: 'city', q, limit: GEO_PAGE })}`),
    LocationPageSchema,
  );
  if (!result.ok) return result;
  return {
    ok: true,
    data: {
      cities: result.data.items.map((city) => ({
        id: city.id,
        name: city.name,
        code: null,
        slug: city.slug,
      })),
      total: result.data.total,
    },
  };
}
