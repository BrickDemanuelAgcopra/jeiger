/**
 * The candidate query, as an OpenSearch body (P65 · `DATE-2`; PDD §10;
 * ADR-073 §4). Pure — no I/O — the shape `buildSearchBody` takes, so a test
 * can assert the clauses without a cluster and the integration suite can run
 * the identical body against one.
 *
 * ## Three layers, in the order they are named
 *
 * **Hard** filters are never relaxed: `searchable`, the entity type, not the
 * viewer, not anybody excluded (blocks, and what P66/P67 register), the
 * viewer's own gender preference (their `who_i_want_to_date` answer against
 * the candidate's `gender`), and the two mutual-fit clauses — the candidate's
 * `seeking` must admit the viewer's gender, and the candidate's own age band,
 * where they set one, must admit the viewer's age. A candidate who never
 * answered admits everyone; a viewer whose age is unknown is admitted only by
 * candidates with no band, because an unanswerable gate refuses.
 *
 * **Basic** filters are the viewer's `dating_preferences` columns: their age
 * band (a range on `birth_days`, exact at query time), distance (always
 * applied — a pool has to be bounded, and the default comes from
 * `search.default_radius_km`), verified only, languages, similar interests.
 *
 * **Advanced** and **ethnicity** filters are `terms` or `range` clauses on the
 * field's own `attributes.*` leaf. The engine hands over only the ones `can()`
 * allowed; this builder does not know what premium means.
 *
 * `relaxed: true` keeps the hard layer and drops the other two, except the
 * distance bound — "show others if I run out" widens the filters, not the
 * map. Retrieval is nearest-first and sized by `dating.candidate_pool_size`;
 * ranking happens in memory afterwards, so the sort here is only what makes
 * the top-K deterministic.
 */

import {
  ATTRIBUTE_FIELD_BUCKETS,
  ATTRIBUTE_FIELD_ROOT,
  birthDaysRangeForAges,
  PEOPLE_FIELDS,
  type DatingAdvancedFilters,
  type DatingBasicFilters,
} from '@jeiger/contracts';

const GENDER_KEY = 'gender';
const LANGUAGES_KEY = 'languages';
const INTERESTS_KEY = 'interests';
const ETHNICITY_KEY = 'ethnicity';

export interface PeopleQueryViewer {
  readonly userId: string;
  readonly ageYears: number | undefined;
  readonly gender: string | undefined;
  readonly seeking: readonly string[];
  readonly interests: readonly string[];
  readonly location: { readonly lat: number; readonly lon: number };
}

/** Which clause an advanced filter takes, resolved from the field's type by the caller. */
export type AdvancedFieldKind = 'select' | 'number';

export interface PeopleQueryInput {
  readonly viewer: PeopleQueryViewer;
  readonly basic: DatingBasicFilters;
  /** The distance actually applied, after defaults and ceilings. */
  readonly distanceKm: number;
  /** Advanced filters the viewer may use, with each field's kind. */
  readonly advanced: DatingAdvancedFilters;
  readonly advancedKinds: ReadonlyMap<string, AdvancedFieldKind>;
  /** Option keys, or `undefined` when the filter is not applied. */
  readonly ethnicity: readonly string[] | undefined;
  readonly excludeIds: readonly string[];
  readonly size: number;
  readonly now: Date;
  readonly relaxed: boolean;
}

/** The three buckets the index's dynamic templates map, by their path segment. */
export type PeopleFieldBucket =
  (typeof ATTRIBUTE_FIELD_BUCKETS)[keyof typeof ATTRIBUTE_FIELD_BUCKETS];

/** `attributes.<bucket>.<leaf>` — the path `attributesOf` writes and this reads. */
export function peopleField(bucket: PeopleFieldBucket, leaf: string): string {
  return `${ATTRIBUTE_FIELD_ROOT}.${bucket}.${leaf}`;
}

export function buildPeopleQuery(input: PeopleQueryInput): Record<string, unknown> {
  const filter = [...hardFilters(input), ...(input.relaxed ? [] : preferenceFilters(input))];
  const mustNot = [{ ids: { values: [input.viewer.userId, ...input.excludeIds] } }];

  return {
    size: input.size,
    track_total_hits: false,
    _source: [ATTRIBUTE_FIELD_ROOT, 'verified', 'updatedAt'],
    query: { bool: { filter, must_not: mustNot } },
    sort: [
      { _geo_distance: { location: input.viewer.location, order: 'asc', unit: 'km' } },
      { id: { order: 'asc' } },
    ],
  };
}

/** Never relaxed. Exported so a test can name them. */
export function hardFilters(input: PeopleQueryInput): Record<string, unknown>[] {
  const { viewer } = input;
  const filters: Record<string, unknown>[] = [
    { term: { searchable: true } },
    { term: { entityType: 'people' } },
    // The map is a bound on retrieval, not a preference: it stays when relaxed.
    { geo_distance: { distance: `${input.distanceKm}km`, location: viewer.location } },
  ];

  if (viewer.seeking.length > 0) {
    filters.push({ terms: { [peopleField('terms', GENDER_KEY)]: [...viewer.seeking] } });
  }

  // Mutual gender: the candidate's seeking admits the viewer, or says nothing.
  const seekingField = peopleField('terms', PEOPLE_FIELDS.seeking);
  filters.push(
    anyOf([
      { bool: { must_not: { exists: { field: seekingField } } } },
      ...(viewer.gender === undefined ? [] : [{ term: { [seekingField]: viewer.gender } }]),
    ]),
  );

  // Mutual age: the candidate's own band admits the viewer's age, or is unset.
  const minField = peopleField('number', PEOPLE_FIELDS.prefAgeMin);
  const maxField = peopleField('number', PEOPLE_FIELDS.prefAgeMax);
  filters.push(
    anyOf([
      { bool: { must_not: { exists: { field: minField } } } },
      ...(viewer.ageYears === undefined
        ? []
        : [{ range: { [minField]: { lte: viewer.ageYears } } }]),
    ]),
    anyOf([
      { bool: { must_not: { exists: { field: maxField } } } },
      ...(viewer.ageYears === undefined
        ? []
        : [{ range: { [maxField]: { gte: viewer.ageYears } } }]),
    ]),
  );

  return filters;
}

/** The viewer's basic, advanced and ethnicity filters. Dropped when relaxed. */
export function preferenceFilters(input: PeopleQueryInput): Record<string, unknown>[] {
  const filters: Record<string, unknown>[] = [];
  const { basic, viewer } = input;

  const band = birthDaysRangeForAges({ min: basic.ageMin, max: basic.ageMax }, input.now);
  if (band.lte !== undefined || band.gt !== undefined) {
    filters.push({ range: { [peopleField('number', PEOPLE_FIELDS.birthDays)]: band } });
  }
  if (basic.verifiedOnly) filters.push({ term: { verified: true } });
  if (basic.languages.length > 0) {
    filters.push({ terms: { [peopleField('terms', LANGUAGES_KEY)]: [...basic.languages] } });
  }
  if (basic.similarInterests) {
    // A viewer with no interests has asked for people who share none: an
    // empty `terms` matches nothing, which is the honest answer.
    filters.push({ terms: { [peopleField('terms', INTERESTS_KEY)]: [...viewer.interests] } });
  }

  for (const [key, value] of Object.entries(input.advanced)) {
    const kind = input.advancedKinds.get(key);
    if (kind === undefined) continue;
    if (kind === 'select' && Array.isArray(value)) {
      filters.push({ terms: { [peopleField('terms', key)]: [...value] } });
    } else if (kind === 'number' && !Array.isArray(value)) {
      const range: Record<string, number> = {};
      if (value.min !== undefined) range['gte'] = value.min;
      if (value.max !== undefined) range['lte'] = value.max;
      filters.push({ range: { [peopleField('number', key)]: range } });
    }
  }

  if (input.ethnicity !== undefined && input.ethnicity.length > 0) {
    filters.push({ terms: { [peopleField('terms', ETHNICITY_KEY)]: [...input.ethnicity] } });
  }

  return filters;
}

function anyOf(should: Record<string, unknown>[]): Record<string, unknown> {
  return { bool: { should, minimum_should_match: 1 } };
}
