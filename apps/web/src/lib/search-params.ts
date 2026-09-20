/**
 * The search URL — `SRCH-1`, `SRCH-3`, feature map §5.
 *
 * ## The page's URL *is* the API's query string
 *
 * `GET /search` takes a flat query for a stated reason, in its own DTO header:
 * "a search has to be a **link**: shareable, bookmarkable, crawlable and
 * cacheable". The same is true of `/search` in this app, and a second
 * vocabulary between the two would be a mapping to get wrong in both
 * directions — a filter that silently stops being applied is the failure mode,
 * and it looks like a ranking change rather than like a bug.
 *
 * So the parameter names here are the API's own: `lat`/`lon` rather than a
 * `near` object, `north`/`south`/`east`/`west` rather than `bounds`, repeated
 * `attr=field:value`. {@link searchParamsToQuery} reassembles them into the
 * `SearchQuery` the shared schema validates, and {@link queryToSearchParams}
 * takes them apart again. The two are inverses, and `test/unit/search-params`
 * asserts that over a query with every field set.
 *
 * ## A malformed parameter widens the search; it never errors
 *
 * `?minRating=banana` is a hand-edited URL, a stale bookmark, or a crawler. The
 * schema rejects it, and the correct response is a broader result list rather
 * than an error page — so {@link searchParamsToQuery} drops what it cannot
 * parse, one field at a time, and reports which. A page can say "we ignored
 * two filters"; it should never say 400.
 *
 * ## This module has no imports from `lib/server`
 *
 * It runs in both halves: the Server Component parses the incoming URL, and the
 * filter panel in the browser builds the next one. Everything here is pure.
 */

import {
  EVENT_FORMATS,
  SEARCH_ENTITY_TYPES,
  SEARCH_SORTS,
  SearchQuerySchema,
  TIME_OF_DAY_BANDS,
  type SearchEntityType,
  type SearchInterpretation,
  type SearchQuery,
} from '@jeiger/contracts';

/** Every parameter name the search URL uses. One list, so a typo is a type error. */
export const SEARCH_PARAM_NAMES = [
  'q',
  'types',
  'categoryIds',
  'topicIds',
  'locationId',
  'lat',
  'lon',
  'radiusKm',
  'north',
  'south',
  'east',
  'west',
  'openNow',
  'priceLevels',
  'minRating',
  'venueCapable',
  'badges',
  'hasMedia',
  'dateFrom',
  'dateTo',
  'formats',
  'timesOfDay',
  'attr',
  'sort',
  'cursor',
  'limit',
] as const;
export type SearchParamName = (typeof SEARCH_PARAM_NAMES)[number];

export interface ParsedSearchUrl {
  /** What survived validation. Always a valid `SearchQuery`. */
  readonly query: SearchQuery;
  /**
   * Parameter names that were present and unusable.
   *
   * Surfaced rather than swallowed: a filter chip that silently did nothing is
   * indistinguishable from a filter that matched everything.
   */
  readonly ignored: readonly string[];
  /**
   * The raw `attr=field:value` strings, in order.
   *
   * Passed through untouched. Only `apps/api` can read them — the attribute
   * catalogue says whether `parking:street,lot` is a terms filter or a typo —
   * so this app carries them and never interprets them.
   */
  readonly attributes: readonly string[];
}

/**
 * The URL a visitor arrived on → the query to run.
 *
 * Two passes, and the order matters: everything is shaped first, then the whole
 * object is validated **once** by the shared schema, so the three cross-field
 * rules (a radius or a viewport but not both; a distance sort needs a point; a
 * date window runs forwards) are enforced by the same code the API uses. If the
 * whole thing is rejected, fields are dropped one at a time until it parses,
 * which is what turns "one bad parameter" into "a broader search" rather than
 * into an empty page.
 */
export function searchParamsToQuery(params: URLSearchParams): ParsedSearchUrl {
  const ignored: string[] = [];
  const shaped: Record<string, unknown> = {};

  const text = params.get('q')?.trim();
  if (text !== undefined && text.length > 0) shaped['q'] = text;

  assign(shaped, 'types', enums(params, 'types', SEARCH_ENTITY_TYPES), ignored);
  assign(shaped, 'categoryIds', list(params, 'categoryIds'), ignored);
  assign(shaped, 'topicIds', list(params, 'topicIds'), ignored);
  assign(shaped, 'locationId', params.get('locationId') ?? undefined, ignored);

  const near = coordinates(params);
  if (near !== undefined) shaped['near'] = near;

  assign(shaped, 'radiusKm', number(params, 'radiusKm', ignored), ignored);

  const bounds = mapBounds(params, ignored);
  if (bounds !== undefined) shaped['bounds'] = bounds;

  assign(shaped, 'openNow', boolean(params, 'openNow'), ignored);
  assign(shaped, 'priceLevels', numbers(params, 'priceLevels'), ignored);
  assign(shaped, 'minRating', number(params, 'minRating', ignored), ignored);
  assign(shaped, 'venueCapable', boolean(params, 'venueCapable'), ignored);
  assign(shaped, 'badges', list(params, 'badges'), ignored);
  assign(shaped, 'hasMedia', boolean(params, 'hasMedia'), ignored);
  assign(shaped, 'dateFrom', params.get('dateFrom') ?? undefined, ignored);
  assign(shaped, 'dateTo', params.get('dateTo') ?? undefined, ignored);
  assign(shaped, 'formats', enums(params, 'formats', EVENT_FORMATS), ignored);
  assign(shaped, 'timesOfDay', enums(params, 'timesOfDay', TIME_OF_DAY_BANDS), ignored);
  assign(shaped, 'sort', enums(params, 'sort', SEARCH_SORTS)?.[0], ignored);
  assign(shaped, 'cursor', params.get('cursor') ?? undefined, ignored);
  assign(shaped, 'limit', number(params, 'limit', ignored), ignored);

  return {
    query: parseOrShrink(shaped, ignored),
    ignored,
    attributes: params.getAll('attr').filter((value) => value.includes(':')),
  };
}

/**
 * A query → the URL that reproduces it.
 *
 * `attributes` is passed separately because {@link ParsedSearchUrl} keeps it
 * separate, for the reason recorded there: this app never interprets an
 * attribute filter, so it never rebuilds one either — it copies the strings.
 */
export function queryToSearchParams(
  query: SearchQuery,
  attributes: readonly string[] = [],
): URLSearchParams {
  const params = new URLSearchParams();

  if (query.q !== undefined) params.set('q', query.q);
  setList(params, 'types', query.types);
  setList(params, 'categoryIds', query.categoryIds);
  setList(params, 'topicIds', query.topicIds);
  if (query.locationId !== undefined) params.set('locationId', query.locationId);

  if (query.near !== undefined) {
    params.set('lat', String(query.near.latitude));
    params.set('lon', String(query.near.longitude));
  }
  if (query.radiusKm !== undefined) params.set('radiusKm', String(query.radiusKm));
  if (query.bounds !== undefined) {
    for (const edge of ['north', 'south', 'east', 'west'] as const) {
      params.set(edge, String(query.bounds[edge]));
    }
  }

  setBoolean(params, 'openNow', query.openNow);
  setList(params, 'priceLevels', query.priceLevels?.map(String));
  if (query.minRating !== undefined) params.set('minRating', String(query.minRating));
  setBoolean(params, 'venueCapable', query.venueCapable);
  setList(params, 'badges', query.badges);
  setBoolean(params, 'hasMedia', query.hasMedia);
  if (query.dateFrom !== undefined) params.set('dateFrom', query.dateFrom);
  if (query.dateTo !== undefined) params.set('dateTo', query.dateTo);
  setList(params, 'formats', query.formats);
  setList(params, 'timesOfDay', query.timesOfDay);

  // Repeated, never comma-joined: a terms filter carries its own commas
  // (`attr=parking:street,lot`) and joining would turn one filter into two
  // malformed ones. The API's own `attr` transform makes the same point.
  for (const attribute of attributes) params.append('attr', attribute);

  if (query.sort !== undefined) params.set('sort', query.sort);
  if (query.cursor !== undefined) params.set('cursor', query.cursor);
  if (query.limit !== undefined) params.set('limit', String(query.limit));

  return params;
}

/**
 * The same URL with one filter changed and the cursor dropped.
 *
 * Dropping `cursor` is the point: a cursor encodes a position in *the previous
 * result set*, so carrying it across a filter change pages into a list that no
 * longer exists. Every control in the filter panel goes through here.
 */
export function withSearchParam(
  params: URLSearchParams,
  name: SearchParamName,
  value: string | readonly string[] | undefined,
): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete(name);
  next.delete('cursor');

  if (value === undefined) return next;
  if (typeof value === 'string') {
    if (value.length > 0) next.set(name, value);
    return next;
  }
  for (const entry of value) next.append(name, entry);
  return next;
}

/** Toggle one value of a repeated parameter. The filter chips' whole behaviour. */
export function toggleSearchParam(
  params: URLSearchParams,
  name: SearchParamName,
  value: string,
): URLSearchParams {
  const current = params.getAll(name).flatMap((entry) => entry.split(','));
  const next = current.includes(value)
    ? current.filter((entry) => entry !== value)
    : [...current, value];

  return withSearchParam(params, name, next);
}

/*
 * ---------------------------------------------------------------------------
 * `SRCH-2`'s natural-language pass — feature map §5 row 3 (P83d)
 * ---------------------------------------------------------------------------
 */

/**
 * The fields a model's reading of a phrase can fill in.
 *
 * Every one is already a parameter this URL understands, which is what makes
 * an interpretation **pinnable**: the reader can turn "what the machine
 * thought you meant" into an ordinary explicit search and then work with it
 * using the same chips as every other filter.
 */
export const INTERPRETED_FIELDS = [
  'categoryIds',
  'locationId',
  'types',
  'openNow',
  'priceLevels',
  'minRating',
  'formats',
  'timesOfDay',
] as const;
export type InterpretedField = (typeof INTERPRETED_FIELDS)[number];

/** Which of them this interpretation actually filled in, in catalogue order. */
export function interpretedFields(interpreted: SearchInterpretation): readonly InterpretedField[] {
  return INTERPRETED_FIELDS.filter((field) => interpreted[field] !== undefined);
}

/**
 * Pin an interpretation into the URL, optionally dropping one of its parts.
 *
 * This is what makes the "understood as" chips **removable**. The API merges
 * an interpretation server-side and answers `interpreted` so a reader can take
 * it back off — but there is nothing to take off while the filters live only
 * in the response. So removing a chip writes the *rest* of the interpretation
 * into the address bar explicitly and drops `nl`, which turns the guess into
 * an ordinary search the reader now owns. Every subsequent change is the
 * filter panel's, unchanged.
 *
 * An explicit parameter always wins, mirroring `mergeInterpretation` on the
 * API side: what the reader asked for is never overwritten by what a model
 * thought they meant. `cursor` goes, for `withSearchParam`'s reason — it
 * encodes a position in the previous result set.
 */
export function pinInterpretation(
  params: URLSearchParams,
  interpreted: SearchInterpretation,
  omit?: InterpretedField,
): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete('nl');
  next.delete('cursor');

  // `q` is the phrase as the reader gave it. The interpretation's own `text`
  // is what the model was shown, which is the same string.
  if (!next.has('q') && interpreted.text.length > 0) next.set('q', interpreted.text);

  for (const field of INTERPRETED_FIELDS) {
    if (field === omit) continue;
    const value = interpreted[field];
    if (value === undefined) continue;
    // Explicit wins: the reader's own parameter is never replaced.
    if (next.has(field)) continue;

    if (Array.isArray(value)) {
      for (const entry of value) next.append(field, String(entry));
    } else {
      next.set(field, String(value));
    }
  }

  return next;
}

/** How many filters are applied, for the "N filters" badge and a "clear" control. */
export function activeFilterCount(params: URLSearchParams): number {
  const uncounted = new Set<string>(['q', 'cursor', 'limit', 'sort', 'lat', 'lon']);
  let count = 0;

  for (const name of SEARCH_PARAM_NAMES) {
    if (uncounted.has(name)) continue;
    // The four viewport edges are one filter, counted on `north` alone —
    // "4 filters" for having panned a map is a number nobody can act on.
    if (name === 'south' || name === 'east' || name === 'west') continue;
    count += params.getAll(name).length === 0 ? 0 : 1;
  }

  return count;
}

/** Which entity types the results are narrowed to, or every one. */
export function selectedTypes(query: SearchQuery): readonly SearchEntityType[] {
  return query.types ?? SEARCH_ENTITY_TYPES;
}

/* ------------------------------------------------------------------ parsing */

/**
 * Validate, and shrink until it parses.
 *
 * The loop drops the *last* field the schema complained about, one at a time,
 * so a bad `minRating` costs the rating filter rather than the whole search.
 * Bounded by the number of keys, so it always terminates; the empty query — a
 * search for everything — is always valid, which is what makes that true.
 */
function parseOrShrink(shaped: Record<string, unknown>, ignored: string[]): SearchQuery {
  let candidate = shaped;

  for (let attempt = 0; attempt <= Object.keys(shaped).length; attempt += 1) {
    const result = SearchQuerySchema.safeParse(candidate);
    if (result.success) return result.data;

    const offending = result.error.issues
      .map((issue) => issue.path[0])
      .find((key): key is string => typeof key === 'string' && key in candidate);

    // A refinement can report a path that is not a key we set (`bounds` when
    // the conflict is with `near`). Nothing left to drop means the shape itself
    // is wrong, and an empty query is the honest fallback.
    if (offending === undefined) break;

    ignored.push(offending);
    const { [offending]: _dropped, ...rest } = candidate;
    candidate = rest;
  }

  return {};
}

function assign(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
  _ignored: string[],
): void {
  // `SearchQuerySchema` is `.strict()` and its refinements distinguish "absent"
  // from "present and undefined", so an undefined value is never set.
  if (value !== undefined) target[key] = value;
}

/** A repeated or comma-separated parameter, the way the API's `QueryArray` reads it. */
function list(params: URLSearchParams, name: string): readonly string[] | undefined {
  const values = params
    .getAll(name)
    .flatMap((entry) => entry.split(','))
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  return values.length === 0 ? undefined : values;
}

function numbers(params: URLSearchParams, name: string): readonly number[] | undefined {
  const values = list(params, name)?.map(Number).filter(Number.isFinite);
  return values === undefined || values.length === 0 ? undefined : values;
}

function enums<T extends string>(
  params: URLSearchParams,
  name: string,
  allowed: readonly T[],
): readonly T[] | undefined {
  const values = list(params, name)?.filter((entry): entry is T =>
    (allowed as readonly string[]).includes(entry),
  );
  return values === undefined || values.length === 0 ? undefined : values;
}

function number(params: URLSearchParams, name: string, ignored: string[]): number | undefined {
  const raw = params.get(name);
  if (raw === null || raw.trim().length === 0) return undefined;

  const value = Number(raw);
  if (!Number.isFinite(value)) {
    ignored.push(name);
    return undefined;
  }
  return value;
}

/**
 * `'false'` → `false`, and anything else absent.
 *
 * Never `Boolean(raw)`, which maps `'false'` to `true` — so `?openNow=false`
 * would mean "open now". The API's DTO declares these as a two-value string
 * enum for exactly this reason, and this is the client half of that decision.
 */
function boolean(params: URLSearchParams, name: string): boolean | undefined {
  const raw = params.get(name);
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return undefined;
}

function coordinates(params: URLSearchParams): { latitude: number; longitude: number } | undefined {
  const latitude = Number(params.get('lat'));
  const longitude = Number(params.get('lon'));

  if (params.get('lat') === null || params.get('lon') === null) return undefined;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return undefined;
  return { latitude, longitude };
}

function mapBounds(
  params: URLSearchParams,
  ignored: string[],
): { north: number; south: number; east: number; west: number } | undefined {
  const edges = (['north', 'south', 'east', 'west'] as const).map((edge) => ({
    edge,
    raw: params.get(edge),
  }));

  if (edges.every((entry) => entry.raw === null)) return undefined;

  /*
   * A partial viewport is not a viewport, and reporting all four rather than
   * whichever one is missing is what tells a page "the map filter was dropped".
   *
   * `entry.raw === null` is checked **before** `Number`, because `Number(null)`
   * is `0` rather than `NaN` — so a URL missing its western edge would
   * otherwise be read as a rectangle that reaches the prime meridian, and the
   * search would quietly cover the wrong half of a city.
   */
  const values = edges.map((entry) => (entry.raw === null ? Number.NaN : Number(entry.raw)));
  if (values.some((value) => !Number.isFinite(value))) {
    for (const entry of edges) ignored.push(entry.edge);
    return undefined;
  }

  const [north, south, east, west] = values as [number, number, number, number];
  return { north, south, east, west };
}

/* ------------------------------------------------------------------ writing */

function setList(
  params: URLSearchParams,
  name: string,
  values: readonly string[] | undefined,
): void {
  if (values === undefined || values.length === 0) return;
  for (const value of values) params.append(name, value);
}

function setBoolean(params: URLSearchParams, name: string, value: boolean | undefined): void {
  if (value === undefined) return;
  params.set(name, value ? 'true' : 'false');
}
