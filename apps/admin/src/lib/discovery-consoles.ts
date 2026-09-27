/**
 * Discovery — the config rows each screen explains and edits (`SRCH-1`..`SRCH-5`;
 * feature map §5, §40 Discovery; P95 · TASK-095).
 *
 * ## Edited through the config editor, not through `PUT /admin/search/settings`
 *
 * P83b's `PUT /admin/search/settings` writes each field at the **global** scope
 * only, and four of these rows are region-scoped (`ranking.weights`,
 * `ranking.scales`, `recommendation.weights`, `search.voice`): a market's own
 * weights — the whole point of a region scope — are unreachable through it. The
 * config editor writes any scope, runs the catalogue's own validator and audits
 * the same way, so every row here goes through it, and the search route is
 * read for the resolved view (`GET /admin/search/settings`, which asks
 * `permission.search.read`) — PRD §12 q858 records the choice.
 *
 * ## One home per row, and two rows that already have one
 *
 * `search.vector` and `search.nl` are AI ▸ Search's (`AI_CONSOLES.search`);
 * Discovery ▸ Search explains them and links there. The test holds both
 * directions.
 *
 * Pure data: no `server-only`, so the test imports it directly.
 */

import {
  fieldErrorsFromZod,
  SearchFeaturedSlotWriteSchema,
  type ConfigKey,
  type FieldError,
  type SearchFeaturedSlotWrite,
} from '@jeiger/contracts';

import { utcInstantOf, type FormRead } from '@/lib/monetization-consoles';

export const DISCOVERY_CONSOLES = {
  search: {
    keys: [
      'search.synonyms',
      'search.typo_tolerance',
      'search.index_rules',
      'search.hybrid',
      'search.voice',
      'search.open_now_horizon_days',
      'search.default_result_count',
      'search.max_result_count',
    ],
  },
  ranking: { keys: ['ranking.weights', 'ranking.scales'] },
  filters: {
    keys: ['search.default_radius_km', 'search.max_radius_km', 'search.time_of_day_bands'],
  },
  trending: {
    keys: [
      'search.suggestions',
      'taxonomy.trending_window_days',
      'taxonomy.trending_min_assignments',
      'taxonomy.trending_limit',
    ],
  },
  recommendations: { keys: ['recommendation.weights', 'recommendation.related'] },
  featured: { keys: ['search.featured_slots_max'] },
} as const satisfies Record<string, { readonly keys: readonly ConfigKey[] }>;

export type DiscoveryConsoleName = keyof typeof DISCOVERY_CONSOLES;

/** The rows a Discovery screen explains and another console edits. */
export const DISCOVERY_ELSEWHERE = {
  'search.vector': '/ai/search',
  'search.nl': '/ai/search',
} as const satisfies Readonly<Partial<Record<ConfigKey, string>>>;

/**
 * A featured-slot form as the write schema's input.
 *
 * Empty text is "any" (`null`), so a slot with no query, category or place is
 * pinned on every search of its type; `startsAt`/`endsAt` are `datetime-local`
 * values read as UTC with `utcInstantOf`, whose exact-shape check refuses what
 * `Date` would happily parse. Everything else is the contracts schema's call.
 */
export function featuredSlotInputOf(form: FormData): FormRead<SearchFeaturedSlotWrite> {
  const startsAt = utcInstantOf(form.get('startsAt'));
  const endsAt = utcInstantOf(form.get('endsAt'));
  const bad: FieldError[] = [];
  if (startsAt === null) bad.push(instantError('startsAt'));
  if (endsAt === null) bad.push(instantError('endsAt'));
  if (bad.length > 0) return { ok: false, fieldErrors: bad };

  const position = text(form, 'position');
  const parsed = SearchFeaturedSlotWriteSchema.safeParse({
    entityType: text(form, 'entityType') ?? '',
    entityId: text(form, 'entityId') ?? '',
    query: text(form, 'query') ?? null,
    categoryId: text(form, 'categoryId') ?? null,
    locationId: text(form, 'locationId') ?? null,
    ...(position === undefined ? {} : { position: Number(position) }),
    startsAt: startsAt ?? null,
    endsAt: endsAt ?? null,
    note: text(form, 'note') ?? '',
  });
  return parsed.success
    ? { ok: true, input: parsed.data }
    : { ok: false, fieldErrors: fieldErrorsFromZod(parsed.error) };
}

function instantError(path: string): FieldError {
  return { path, code: 'invalid_instant', message: 'Use the date picker (UTC).' };
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}
