/**
 * `PEOPLE_INDEX` — the one read `modules/dating` makes of `people_index`
 * (P65 · `DATE-2`; PDD §10; ADR-073 §4).
 *
 * `SearchModule` exports the document registry and two ports, and its header
 * says why a module that wants to *run* a search should otherwise call the
 * HTTP surface everybody else does. The candidate query is the second
 * exception `VENUE_INDEX` was the first of, and for a stronger reason: the
 * people index is deliberately unreachable through `/search`
 * (`PUBLIC_SEARCH_TYPES`), so the dating engine is the *only* reader it has.
 *
 * The port takes a finished body rather than a typed query because the
 * candidate query is the dating module's own rule — hard, basic, premium and
 * regional filters over the profile catalogue — and restating it here would
 * put `DATE-2` in `modules/search`. What the port guarantees is the index:
 * a body handed to it is run against `people_index` and nothing else.
 */

import type { SearchHits } from '../index/search-index.service.js';

export interface PeopleIndexPort {
  /**
   * Run one query body against the people index. Throws when the index cannot
   * answer; the caller decides what an unreachable index means.
   */
  search(body: Record<string, unknown>): Promise<SearchHits>;
}

export const PEOPLE_INDEX = Symbol.for('jeiger:search:people-index');
