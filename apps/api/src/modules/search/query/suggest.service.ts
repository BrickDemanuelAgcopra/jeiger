/**
 * Type-ahead suggestions and trending searches (`SRCH-2`; feature map §5 row 2,
 * "Search suggestions, trending searches" / "Suggestion & trending algorithms";
 * ADR-092, PRD §12 question 127).
 *
 * ## What a suggestion is made of, and why each source is the one it is
 *
 * Three kinds, in the order a panel should show them:
 *
 *  - **`query`** — a phrase a *population* searched for, from
 *    `search_query_stats`. It is the only source that answers "what do people
 *    here actually look for", and it is the one PRD §12 q127 left open: the web
 *    panel has been reading this browser's `localStorage` since P36 because
 *    `SRCH-2` had no endpoint. It now has one, and a recent search staying on
 *    the device is still right — this is the *population* half.
 *  - **`category`** — a catalogued category whose name begins with the prefix.
 *    Tapping it is a filter rather than a second text search, so the suggestion
 *    carries the id.
 *  - **`entity`** — a listing, group or event whose name begins with the
 *    prefix, through the index. `match_phrase_prefix` on the existing `name`
 *    field rather than a `search_as_you_type` field, because the second would
 *    be a mapping change and therefore a rebuild, for a panel.
 *
 * ## Two rules, and neither is sufficient alone
 *
 * A `query` suggestion is something one person typed being shown to another, so
 * it passes **both** of:
 *
 *  - `search.suggestions.minSearches` — a volume floor, in the spirit of
 *    `rsvp.insights_min_cohort`. A phrase searched once is far more likely to
 *    be one person's than a phrase searched two hundred times. It bounds
 *    **searches rather than searchers**, and it cannot do otherwise:
 *    `search_query_stats` has no account id, so one determined person clears
 *    any floor.
 *  - `isPublishableQueryText` — the platform's own scrubber, which is what
 *    catches the phrase no count can. A search box is exactly where people
 *    paste an address, an email and their own name.
 *
 * The other two kinds are already public: a category is a catalogue and an
 * entity is a document a logged-out visitor can search for by hand.
 *
 * ## It never fails the panel
 *
 * A source that throws contributes nothing and the other two still answer. A
 * type-ahead is chrome, and a 500 in it breaks a search box that would
 * otherwise have worked — the argument `SearchService.attributeGroupsOf`
 * records for the filter sidebar.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  isPublishableQueryText,
  normaliseSearchText,
  PUBLIC_SEARCH_TYPES,
  type SearchEntityType,
  type SearchSuggestion,
  type SearchSuggestions,
  type SearchTrending,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { CategoryService } from '../../taxonomy/categories/category.service.js';
import { SearchAnalyticsService } from '../analytics/search-analytics.service.js';
import { SearchIndexService } from '../index/search-index.service.js';
import { SUGGEST_ENTITY_LIMIT, SUGGEST_NAME_MAX_EXPANSIONS } from '../search.constants.js';

@Injectable()
export class SuggestService {
  private readonly logger = new Logger(SuggestService.name);

  constructor(
    private readonly config: ConfigStore,
    private readonly analytics: SearchAnalyticsService,
    private readonly categories: CategoryService,
    private readonly index: SearchIndexService,
  ) {}

  /**
   * The panel for one prefix.
   *
   * @param region The alpha-2 country from `request.geo`. It scopes the config
   * only — the suggestions themselves are platform-wide, because
   * `search_query_stats` counts by day and query and deliberately carries no
   * region on the aggregate.
   */
  async suggest(
    prefix: string,
    types: readonly SearchEntityType[] | undefined,
    region?: string,
    now: Date = new Date(),
  ): Promise<SearchSuggestions> {
    const scope: { region?: string } = region === undefined ? {} : { region };
    const settings = await this.config.get('search.suggestions', scope);
    const normalised = normaliseSearchText(prefix);

    if (!settings.enabled || normalised.length < settings.minPrefixLength) {
      return { suggestions: [] };
    }

    const searched = types === undefined ? PUBLIC_SEARCH_TYPES : types.filter(isPublicType);

    const [queries, categories, entities] = await Promise.all([
      this.queryCompletions(normalised, settings.minSearches, settings.maxResults, now),
      this.categoryMatches(normalised, settings.maxResults),
      this.entityMatches(normalised, searched, settings.maxResults),
    ]);

    /*
     * Interleaved by kind rather than concatenated, so a prefix with forty
     * matching listings does not push every category and every popular phrase
     * off a panel of eight. One from each kind in turn, until the cap.
     */
    return { suggestions: interleave([queries, categories, entities], settings.maxResults) };
  }

  /** The most-searched phrases of the configured window. */
  async trending(region?: string, now: Date = new Date()): Promise<SearchTrending> {
    const scope: { region?: string } = region === undefined ? {} : { region };
    const settings = await this.config.get('search.suggestions', scope);
    const from = daysBefore(now, settings.trendingDays);
    const to = isoDate(now);

    if (!settings.enabled) return { from, to, terms: [] };

    try {
      const terms = await this.analytics.trending(
        from,
        settings.trendingMinSearches,
        // Over-fetched, because `isPublishableQueryText` removes rows after the
        // query: asking for exactly `trendingMax` and then filtering would make
        // a list of ten shrink to seven whenever somebody searched an address.
        settings.trendingMax * OVERFETCH,
      );

      return {
        from,
        to,
        terms: terms
          .filter((term) => isPublishableQueryText(term.text))
          .slice(0, settings.trendingMax),
      };
    } catch (error) {
      this.logger.warn(
        `no trending terms: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { from, to, terms: [] };
    }
  }

  /* ---------------------------------------------------------------- private */

  private async queryCompletions(
    prefix: string,
    minSearches: number,
    limit: number,
    now: Date,
  ): Promise<SearchSuggestion[]> {
    try {
      const rows = await this.analytics.completions(
        prefix,
        daysBefore(now, COMPLETION_WINDOW_DAYS),
        minSearches,
        limit * OVERFETCH,
      );

      return rows
        .filter((row) => isPublishableQueryText(row.text))
        .slice(0, limit)
        .map((row) => ({ text: row.text, kind: 'query' as const, id: null, entityType: null }));
    } catch (error) {
      this.logger.debug(
        `no query completions: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
  }

  private async categoryMatches(prefix: string, limit: number): Promise<SearchSuggestion[]> {
    try {
      const all = await this.categories.list({ status: 'active' });
      return all
        .filter((category) => normaliseSearchText(category.name).startsWith(prefix))
        .toSorted((left, right) => left.name.localeCompare(right.name))
        .slice(0, limit)
        .map((category) => ({
          text: category.name,
          kind: 'category' as const,
          id: category.id,
          entityType: null,
        }));
    } catch (error) {
      this.logger.debug(
        `no category suggestions: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
  }

  /**
   * Names beginning with the prefix, through the index.
   *
   * Filtered on `searchable` like every other read of these indexes, so a
   * suggestion can never name a document a search would refuse to return — a
   * type-ahead is a *preview* of the results, and one offering a private group
   * would be a leak with a click behind it.
   */
  private async entityMatches(
    prefix: string,
    types: readonly SearchEntityType[],
    limit: number,
  ): Promise<SearchSuggestion[]> {
    if (types.length === 0) return [];

    try {
      const found = await this.index.search(types, {
        size: Math.min(limit, SUGGEST_ENTITY_LIMIT),
        _source: ['name', 'entityType'],
        query: {
          bool: {
            filter: [{ term: { searchable: true } }],
            must: [
              {
                match_phrase_prefix: {
                  name: { query: prefix, max_expansions: SUGGEST_NAME_MAX_EXPANSIONS },
                },
              },
            ],
          },
        },
      });

      return found.hits.flatMap((hit) => {
        const name = hit.source['name'];
        const entityType = hit.source['entityType'];
        if (typeof name !== 'string' || !isPublicType(entityType)) return [];
        return [{ text: name, kind: 'entity' as const, id: hit.id, entityType }];
      });
    } catch (error) {
      this.logger.debug(
        `no entity suggestions: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
  }
}

/**
 * How many days of searches a completion looks back over.
 *
 * Wider than the trending window on purpose: trending is about *now*, while a
 * completion is about whether a phrase is one people use at all, and a month
 * is what makes a floor of five reachable for anything but the top queries.
 * A constant rather than a row, because it is the shape of the question rather
 * than a product decision — `search.suggestions.minSearches` is the knob.
 */
const COMPLETION_WINDOW_DAYS = 30;

/**
 * How much more than the cap is fetched before the publishable filter runs.
 *
 * `isPublishableQueryText` removes rows *after* the query, so asking for
 * exactly the cap would make a list of eight shrink whenever somebody searched
 * an address. Three times is generous for a filter that rejects a small
 * fraction of ordinary phrases.
 */
const OVERFETCH = 3;

/** `people` is never suggested, for the reason `/search` never returns it. */
function isPublicType(value: unknown): value is SearchEntityType {
  return (PUBLIC_SEARCH_TYPES as readonly string[]).includes(value as string);
}

/**
 * One from each list in turn, until the cap.
 *
 * So a prefix with forty matching listings does not push every category and
 * every popular phrase off a panel of eight — which is what concatenating
 * would do, and which would make the two cheapest and most useful kinds
 * invisible exactly when the third is most crowded.
 */
function interleave(
  lists: readonly (readonly SearchSuggestion[])[],
  cap: number,
): SearchSuggestion[] {
  const out: SearchSuggestion[] = [];
  const longest = Math.max(0, ...lists.map((list) => list.length));

  for (let position = 0; position < longest && out.length < cap; position += 1) {
    for (const list of lists) {
      const entry = list[position];
      if (entry === undefined || out.length >= cap) continue;
      // Two kinds can name the same words — a category called "Coffee" and the
      // phrase people type. One row, and the first kind wins.
      if (out.some((existing) => existing.text === entry.text)) continue;
      out.push(entry);
    }
  }
  return out;
}

function isoDate(at: Date): string {
  return at.toISOString().slice(0, 10);
}

function daysBefore(at: Date, days: number): string {
  return isoDate(new Date(at.getTime() - days * 24 * 60 * 60 * 1_000));
}
