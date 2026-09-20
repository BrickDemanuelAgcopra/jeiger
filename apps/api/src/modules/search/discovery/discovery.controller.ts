/**
 * `SRCH-4`'s discovery surface — feature map §5 row 6 (ADR-094).
 *
 * Three routes, three shapes, and the split is deliberate: a shelf answers
 * result cards, "suggested interests" answers taxonomy topics and "People also
 * search for" answers phrases. One polymorphic `/discovery/:module` would mean
 * a client parsing a union to discover what it had asked for.
 *
 * Every route is a **literal** on this path, so P54's ordering trap does not
 * arise: there is no `:param` here for `interests` or `related` to be read as.
 * `test/route-shadowing.e2e.test.ts` holds the shipped router to that.
 *
 * ## All three are `@Public()`, and none carries `@Requires()`
 *
 * Browsing is not a capability anybody sells — `SearchController`'s standing
 * argument, and §29's matrix names no tier of any of this, so a feature key
 * would refuse every account at `can()`'s `plan` step rather than gate anything
 * (P83a's rule, `AiGateKey` writes it out).
 *
 * No waiver is filed for them, and that is not an omission either:
 * `requires-sweep.e2e.test.ts` sweeps **mutating** routes only, so a read needs
 * no entry. `POST /search/voice` has one because it is a POST.
 *
 * `SRCH-1` promises a directory searchable logged-out, and a shelf is the same
 * directory arranged rather than queried. A reader with a session gets more out
 * of Recommended and suggested interests because `ViewerAffinityService` can
 * answer for them; a visitor gets the market's own selection, which is the
 * honest answer to "what should I show somebody I know nothing about".
 *
 * ## What the session is read for, and what it is not
 *
 * `request.user?.id`, handed to `ViewerAffinityService` and nowhere else — so a
 * shelf, like a search, never sees a profile, a like or an RSVP: only the
 * taxonomy ids a contributing module chose to answer with.
 *
 * ## The point comes from the caller and the region does not
 *
 * `lat`/`lon` are parameters because a reader browsing "near you" is saying
 * where they are, and a browser's geolocation is the only thing that knows. The
 * **region** is `request.geo` and never a parameter, for `SearchController`'s
 * reason: it scopes the region-level config these routes resolve
 * (`ranking.scales`, `recommendation.weights`) and a caller who could name it
 * would be choosing their own market's tuning.
 */

import { Controller, Get, Query, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  DiscoveryResponse,
  RelatedQueriesResponse,
  SuggestedInterestsResponse,
} from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import {
  DiscoveryQueryDto,
  DiscoveryResponseDto,
  RelatedQueriesQueryDto,
  RelatedQueriesResponseDto,
  SuggestedInterestsQueryDto,
  SuggestedInterestsResponseDto,
} from '../dto/discovery.dto.js';
import { DiscoveryService } from './discovery.service.js';
import { RelatedQueriesService } from './related-queries.service.js';
import { SuggestedInterestsService } from './suggested-interests.service.js';

/**
 * The slice of the request this reads — `SearchController`'s, minus the halves
 * a shelf has no use for. No entitlement context, because nothing here is
 * gated; no ads client context, because a shelf runs no auction.
 */
type DiscoveryRequest = {
  geo?: { country?: string; city?: string };
  user?: { id?: string };
};

@ApiTags('search')
@Controller({ path: 'discovery', version: '1' })
export class DiscoveryController {
  constructor(
    private readonly discovery: DiscoveryService,
    private readonly interests: SuggestedInterestsService,
    private readonly related: RelatedQueriesService,
  ) {}

  /**
   * `GET /discovery` — the shelves.
   *
   * Several shelves in one request rather than one request per shelf, because a
   * discovery page renders them together and six round trips to draw one screen
   * is latency nobody asked for. Each shelf is an independent query and one
   * failing does not fail the others.
   */
  @Get()
  @Public()
  @ApiOperation({
    summary:
      'The discovery shelves: Recommended, Hot & New, Popular, Near you and the suggestions.',
    description:
      'Each shelf is a pool its name describes — new, nearby, popular, upcoming — ordered by ' +
      '`recommendation.weights`. With no weights set a shelf is its pool in a stable daily ' +
      'shuffle, which `seedDay` names. `near_you` needs `lat`/`lon` and reports ' +
      '`unavailableReason: "location_required"` without them. Shelves do not paginate: use ' +
      '`/search` with the equivalent filters for a scroll.',
  })
  @ApiOkResponse({ type: DiscoveryResponseDto })
  async shelves(
    @Query() query: DiscoveryQueryDto,
    @Req() request: DiscoveryRequest,
  ): Promise<DiscoveryResponse> {
    return this.discovery.shelves(
      {
        ...(query.shelves === undefined ? {} : { shelves: query.shelves }),
        ...(query.limit === undefined ? {} : { limit: query.limit }),
      },
      {
        ...(request.geo?.country === undefined ? {} : { region: request.geo.country }),
        ...(request.user?.id === undefined ? {} : { userId: request.user.id }),
        // Both or neither: half a point is not a place, and the DTO validates
        // each independently because a caller may legitimately send neither.
        point:
          query.lat === undefined || query.lon === undefined
            ? null
            : { lat: query.lat, lon: query.lon },
      },
    );
  }

  /**
   * `GET /discovery/interests` — topics this reader might want.
   *
   * Counted over searchable documents: the topics that appear alongside the
   * ones they already follow, or the market's most common where they follow
   * none. `documentCount` is a count of rows and never of people.
   */
  @Get('interests')
  @Public()
  @ApiOperation({
    summary: 'Taxonomy topics to follow, from what this reader already follows.',
    description:
      'Topics co-occurring on searchable documents with the viewer’s own, minus the ones they ' +
      'already have. A visitor gets the most common topics in the directory. Taxonomy topics ' +
      'only — the profile’s `interests` catalogue is a different vocabulary (PRD §12 q573).',
  })
  @ApiOkResponse({ type: SuggestedInterestsResponseDto })
  async suggestedInterests(
    @Query() query: SuggestedInterestsQueryDto,
    @Req() request: DiscoveryRequest,
  ): Promise<SuggestedInterestsResponse> {
    const interests = await this.interests.suggest(
      {
        ...(request.geo?.country === undefined ? {} : { region: request.geo.country }),
        ...(request.user?.id === undefined ? {} : { userId: request.user.id }),
      },
      query.limit,
    );
    return { interests };
  }

  /**
   * `GET /discovery/related` — "People also search for".
   *
   * **The relation is "finds similar things", not "was searched by the same
   * person"**, and the description says so on the route because the shelf's
   * name promises the second. `search_query_stats` carries no account id and no
   * session id (PRD §12 q67), so this platform cannot answer co-occurrence
   * without starting a browsing history it deliberately does not keep.
   *
   * A read of one indexed table and nothing more: the relation is built nightly
   * in the `indexer` deployable, because comparing every published phrase with
   * every other is not work to do while somebody waits for a page.
   */
  @Get('related')
  @Public()
  @ApiOperation({
    summary: 'Phrases whose results overlap this one’s.',
    description:
      'Computed nightly from public aggregates: two phrases are related when they find largely ' +
      'the same documents. NOT co-occurrence — no search is attributed to an account or a ' +
      'session anywhere in this platform. Empty until the build has run and until phrases clear ' +
      '`search.suggestions.minSearches` and the PII scrubber.',
  })
  @ApiOkResponse({ type: RelatedQueriesResponseDto })
  async relatedQueries(@Query() query: RelatedQueriesQueryDto): Promise<RelatedQueriesResponse> {
    return this.related.relatedTo(query.q);
  }
}
