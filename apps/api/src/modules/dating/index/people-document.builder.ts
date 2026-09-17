/**
 * A person, as `people_index` stores them (P65 · `DATE-2`; PDD §10, §11;
 * ADR-073 §3). Pure: the contributor gathers, this decides.
 *
 * ## The document is the shared `SearchDocument` shape
 *
 * `people_index` has the same strict mapping as the four directory indexes,
 * so every profile-field answer rides the `attributes.{terms,number,bool}.*`
 * dynamic buckets under **its own field key** — PDD §11's "filters map from
 * the catalogue to index fields at index time so admin-added attributes
 * become filterable without code changes", applied to the profile catalogue.
 * An administrator adding a filterable field tomorrow is indexed tomorrow.
 * The engine's five own leaves are `PEOPLE_FIELDS`, named in contracts so the
 * query builder cannot spell them differently.
 *
 * ## Two decisions, and their direction
 *
 * **`null` (delete) versus `searchable: false` (keep, hide).** Date Mode off
 * with `dating.mode_off_effects.hiddenFromCandidates` deletes: the person
 * has left the pool and nothing may read the document. A visibility
 * contributor (P71's Snooze, Incognito) hides: the person is still a dater
 * and their document is kept for the day they return — the case
 * `SearchDocument.searchable` was written for.
 *
 * **What is absent is absent.** An answer the owner did not make public is
 * not in `facts.answers` (the port filtered it), so it is not here, so no
 * filter can match it. This builder adds nothing the port did not hand over.
 */

import {
  birthDaysOf,
  PEOPLE_FIELDS,
  type DatingModeOffEffects,
  type SearchAttributeValues,
} from '@jeiger/contracts';

import type { SearchDocument } from '../../search/index/search-document.types.js';
import type { DatingProfileFacts } from '../../profile/directory/dating-profiles.port.js';
import type { DatingPreferences } from '../preferences/dating-preferences.store.js';

const BIRTHDATE_KEY = 'birthdate';
const SEEKING_KEY = 'who_i_want_to_date';

/** The name a document carries when the profile has none. Never rendered by this engine. */
const NAMELESS = 'Member';

export interface PeopleDocumentInput {
  readonly facts: DatingProfileFacts;
  /** `undefined` when the person never saved preferences. */
  readonly preferences: DatingPreferences | undefined;
  /** A visibility contributor said so. */
  readonly hidden: boolean;
  /** Holds `fast_track` (Premium+ priority). */
  readonly priority: boolean;
  readonly offEffects: DatingModeOffEffects;
}

/** The document, or `null` to delete it. */
export function toPeopleDocument(input: PeopleDocumentInput): SearchDocument | null {
  const { facts } = input;
  if (!facts.datingEnabled && input.offEffects.hiddenFromCandidates) return null;

  const attributes = attributesOf(input);
  const updatedAt = new Date(facts.updatedAtMs).toISOString();

  return {
    id: facts.userId,
    entityType: 'people',
    searchable: !input.hidden,
    slug: facts.userId,
    name: facts.displayName ?? NAMELESS,
    description: null,
    keywords: [],
    tags: [],
    categoryIds: [],
    categorySlugs: [],
    categoryLabels: [],
    topicIds: [],
    location: facts.location === null ? null : { lat: facts.location.lat, lon: facts.location.lon },
    locationId: facts.location?.locationId ?? null,
    locationPath: [],
    region: facts.country,
    city: null,
    imageIds: [],
    badges: [],
    highlights: [],
    rating: null,
    reviewCount: 0,
    attributes,
    createdAt: facts.createdAt,
    updatedAt,
    verified: facts.verified,
  };
}

/** Every answer under its own key; the engine's own five under `PEOPLE_FIELDS`. */
export function attributesOf(input: PeopleDocumentInput): SearchAttributeValues {
  const bool: Record<string, boolean> = { [PEOPLE_FIELDS.priority]: input.priority };
  const terms: Record<string, string[]> = {};
  const number: Record<string, number> = {};

  for (const answer of input.facts.answers) {
    if (answer.key === BIRTHDATE_KEY) {
      const days = typeof answer.value === 'string' ? birthDaysOf(answer.value) : undefined;
      if (days !== undefined) number[PEOPLE_FIELDS.birthDays] = days;
      continue;
    }
    if (answer.key === SEEKING_KEY) {
      const keys = stringsOf(answer.value);
      if (keys.length > 0) terms[PEOPLE_FIELDS.seeking] = keys;
      continue;
    }
    switch (answer.type) {
      case 'number': {
        if (typeof answer.value === 'number' && Number.isFinite(answer.value)) {
          number[answer.key] = answer.value;
        }
        break;
      }
      case 'single_select': {
        if (typeof answer.value === 'string' && answer.value.length > 0) {
          terms[answer.key] = [answer.value];
        }
        break;
      }
      case 'multi_select': {
        const keys = stringsOf(answer.value);
        if (keys.length > 0) terms[answer.key] = keys;
        break;
      }
      default: {
        // `date` other than the birthdate, and the non-filterable types the
        // port never sends: nothing to filter on.
        break;
      }
    }
  }

  const ageMin = input.preferences?.basic.ageMin ?? null;
  const ageMax = input.preferences?.basic.ageMax ?? null;
  if (ageMin !== null) number[PEOPLE_FIELDS.prefAgeMin] = ageMin;
  if (ageMax !== null) number[PEOPLE_FIELDS.prefAgeMax] = ageMax;

  return { bool, terms, number };
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : [];
}
