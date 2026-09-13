/**
 * `VENUE_INDEX`, answered from `business_index`. See the port.
 *
 * The body is built here rather than through `buildSearchBody`, because the
 * venue search has a filter the general search does not (`venueCapacity`) and
 * none of the things that make the general body what it is — sponsored slots,
 * attribute filters, highlights, cursors. What it does share is the text
 * clause, and that is reused: `buildTextClauses` with the same
 * `search.typo_tolerance`, so "Hotel Adlon" is found by the same typo in both
 * boxes.
 *
 * Only published listings are in the index at all (`BusinessSearchContributor`
 * deletes the rest), so the index answering "venue-capable" is the flag; the
 * caller still hydrates from PostgreSQL and re-checks both, because a document
 * can be one CDC delivery behind the row.
 */

import { Injectable } from '@nestjs/common';

import { ConfigStore } from '../../config/config-store.service.js';
import { SearchIndexService } from '../index/search-index.service.js';
import { buildTextClauses } from './query-builder.js';
import type { VenueIndexPort, VenueIndexQuery } from './venue-index.port.js';

@Injectable()
export class VenueIndexService implements VenueIndexPort {
  constructor(
    private readonly index: SearchIndexService,
    private readonly config: ConfigStore,
  ) {}

  async find(query: VenueIndexQuery): Promise<readonly string[]> {
    const filters: Record<string, unknown>[] = [{ term: { venueCapable: true } }];
    if (query.minCapacity !== undefined) {
      filters.push({ range: { venueCapacity: { gte: query.minCapacity } } });
    }
    if (query.categoryId !== undefined) {
      filters.push({ term: { categoryIds: query.categoryId } });
    }
    const point =
      query.center === undefined
        ? null
        : { lat: query.center.latitude, lon: query.center.longitude };
    if (point !== null && query.radiusKm !== undefined) {
      filters.push({ geo_distance: { distance: `${query.radiusKm}km`, location: point } });
    }

    const text =
      query.text === undefined
        ? []
        : buildTextClauses({ q: query.text }, await this.config.get('search.typo_tolerance'));

    const tiebreak = { id: { order: 'asc' } };
    const body = {
      size: query.limit,
      _source: false,
      track_total_hits: false,
      query: {
        bool: {
          filter: filters,
          ...(text.length === 0 ? {} : { should: text, minimum_should_match: 1 }),
        },
      },
      sort:
        point === null
          ? [{ _score: { order: 'desc' } }, tiebreak]
          : [{ _geo_distance: { location: point, order: 'asc', unit: 'km' } }, tiebreak],
    };

    const found = await this.index.search(['business'], body);
    return found.hits.map((hit) => hit.id);
  }
}
