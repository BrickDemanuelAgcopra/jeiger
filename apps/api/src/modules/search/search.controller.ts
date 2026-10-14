/**
 * The public search surface — `SRCH-1`, `SRCH-3`, `SRCH-5`, `SRCH-2`, `BIZ-6`.
 *
 * **Four of the five routes are `@Public()`; `POST voice` is not.** A directory that could not be searched
 * logged-out would not be a directory: `SRCH-1` is a consumer-facing keyword,
 * category, location and map search across five entity types, and the results
 * are the same rows a search engine crawls.
 *
 * The session is read for exactly two things, and a logged-out search is
 * complete without either. Since P79, the auction's sponsored results, which
 * honour the viewer's ad-free perk and frequency caps (`SPONSORED_UNITS`).
 * Since P83c, `SRCH-4`'s **`interest` ranking term** — and only through
 * `ViewerAffinityService`, which answers in taxonomy category and topic ids:
 * a search never sees a profile, a like or an RSVP, and a visitor is simply
 * ranked on the five terms that need no viewer.
 *
 * ## There is no `@Requires()`, and that is not an oversight
 *
 * Searching is not a capability anybody sells. A `@Requires` with no
 * entitlement behind it reads as enforcement while enforcing nothing — the
 * argument `ProductsController` and `BusinessSubmissionsController` both
 * record. What applies instead is the throttler's default bucket.
 *
 * The one filter that *will* be gated is `filters.advanced` (feature map §29),
 * and it will be gated where the advanced filters actually are: `DATE-2`'s
 * people search in P65. Gating the whole endpoint for it would put every
 * business search behind a dating entitlement.
 *
 * ## `POST voice` needs a session, and the reason is money rather than privacy
 *
 * A text search is free and cacheable. A transcription is a per-call vendor
 * charge on a recording **nothing can cache**, because every recording is
 * unique — so an anonymous route would be a money faucet with no account to
 * rate-limit. It carries no `@Requires()` either (§29 sells no tier of voice
 * search, so a key would refuse everybody at the `plan` step), and what stands
 * in for the capability is exactly what a reviewer can check on the handler:
 * the missing `@Public()` and `@AiThrottle()`. `SRCH-1`'s promise that the
 * directory is searchable logged-out is untouched — typing still works.
 *
 * ## The query is flat and the schema reassembles it
 *
 * A search has to be a link, so the point, the viewport and the attribute map
 * arrive as flat parameters. This controller shapes them back into a
 * `SearchQuery` and hands it to the service, which validates the whole thing
 * with the same schema every client applies. The three cross-field rules live
 * there, once.
 */

import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
  PayloadTooLargeException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { SEARCH_VOICE_MAX_BYTES_CEILING } from '@jeiger/contracts';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type {
  InterpretedSearchResponse,
  SearchFilterPanel,
  SearchSuggestions,
  SearchTrending,
  VoiceSearchResult,
} from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../entitlement/can/entitlement-context.js';
import { buildFlagContext, type FlagRequestContext } from '../flags/flag-context.js';
import { buildRequestContext } from '../identity/request-context.js';
import { AiThrottle } from '../../security/throttle-buckets.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  FilterPanelQueryDto,
  SearchFilterPanelDto,
  SearchQueryDto,
  SearchResponseDto,
  SuggestQueryDto,
  SuggestResponseDto,
  TrendingResponseDto,
  VoiceSearchResponseDto,
  type BooleanString,
} from './dto/search.dto.js';
import { SearchQueryRejectedError, SearchService } from './query/search.service.js';
import { SuggestService } from './query/suggest.service.js';
import { VoiceSearchRejectedError, VoiceSearchService } from './query/voice-search.service.js';

/**
 * Multer's limits for `POST /search/voice` (TASK-109a2, ASVS 12.1.1).
 *
 * `SearchModule` registers no `MulterModule`, so without these the upload was
 * memory storage with no size bound — the configured `search.voice.maxBytes`
 * was checked only after the whole body was already in memory. One file, no
 * larger than the ceiling the config itself cannot exceed.
 */
export const VOICE_UPLOAD_OPTIONS = {
  limits: { fileSize: SEARCH_VOICE_MAX_BYTES_CEILING, files: 1 },
} as const;

/**
 * The slice of the request this reads.
 *
 * The country comes from `request.geo`, which `GeoContextMiddleware` writes
 * from edge headers, and **never** from a parameter: it scopes the region-level
 * config a search resolves (`search.default_radius_km`, the time-of-day bands)
 * and it is the dimension `ANA-1` groups query analytics by. A caller who could
 * name their own would be choosing both.
 */
type GeoAwareRequest = EntitlementRequest &
  FlagRequestContext & {
    geo?: { country?: string; city?: string };
    ip?: string;
    headers?: Record<string, string | string[] | undefined>;
  };

@ApiTags('search')
@Controller({ path: 'search', version: '1' })
export class SearchController {
  constructor(
    private readonly search: SearchService,
    private readonly suggestions: SuggestService,
    private readonly voice: VoiceSearchService,
  ) {}

  /**
   * `GET /search` — `SRCH-1`.
   *
   * **Declared before `/filters` is not necessary here**, because `filters` is
   * a literal on a different path segment; the ordering trap `ProductsController`
   * records applies to a route that would be read as a parameter, and there is
   * no `:id` on this controller.
   */
  @Get()
  @Public()
  @ApiOperation({
    summary: 'Search businesses, products, groups and events.',
    description:
      'Keyword, category, location, near-me and map-bounds search with the SRCH-3 filters. ' +
      'Sponsored results — editorial slots, then the ads auction (ADS-1) — are pinned to the first page and ' +
      'carry `sponsored: true`; an auction result also carries `ad.impressionId` for `POST /ads/clicks`. ' +
      'Paginate by echoing `nextCursor`.',
  })
  @ApiOkResponse({ type: SearchResponseDto })
  async searchAll(
    @Query() query: SearchQueryDto,
    @Req() request: GeoAwareRequest,
  ): Promise<InterpretedSearchResponse> {
    try {
      const client = buildRequestContext({ ip: request.ip, headers: request.headers ?? {} });
      return await this.search.searchFromParams(
        shapeQuery(query),
        query.attr ?? [],
        {
          ...(request.geo?.country === undefined ? {} : { region: request.geo.country }),
          // P79: who is asking, for the sponsored results alone.
          viewer: {
            userId: request.user?.id,
            entitlement: buildEntitlementContext(request),
            flags: buildFlagContext(request, { platform: client.platform }),
          },
          client: { ip: client.ip, userAgent: client.userAgent, platform: client.platform },
        },
        query.nl === 'true',
      );
    } catch (error) {
      if (error instanceof SearchQueryRejectedError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  /**
   * `GET /search/filters` — the filter panel, derived from the taxonomy.
   *
   * Served rather than compiled into each client, because the whole point of
   * `filter_mapping_json` is that an administrator adds an attribute and it
   * becomes a filter. A panel baked into three apps would need three
   * deployments to show it.
   */
  @Get('filters')
  @Public()
  @ApiOperation({
    summary: 'The filters available, and the options each one offers.',
    description:
      'Generated from the taxonomy’s attributes and their `filterMapping`. Pass `categoryId` to ' +
      'narrow the panel to the attribute families that category claims.',
  })
  @ApiOkResponse({ type: SearchFilterPanelDto })
  async filters(@Query() query: FilterPanelQueryDto): Promise<SearchFilterPanel> {
    return this.search.filterPanel(query.categoryId);
  }

  /**
   * `GET /search/suggest` — `SRCH-2`'s type-ahead, and PRD §12 question 127's
   * answer.
   *
   * `@Public()` like the search it previews. Three kinds in one panel: phrases
   * a *population* searched for, categories, and names from the index. A
   * `query` suggestion passes a volume floor **and** the platform's PII
   * scrubber before it is shown to anybody — `search_query_stats` is safe to
   * count and not safe to publish, and neither rule is sufficient alone. The
   * floor bounds *searches* rather than searchers, because the aggregate
   * carries no account id and counting people would mean attributing a query
   * to one.
   *
   * A recent search staying in the browser's own storage is still right: this
   * is the population half, not the personal one.
   */
  @Get('suggest')
  @Public()
  @ApiOperation({
    summary: 'Type-ahead suggestions for a prefix.',
    description:
      'Popular phrases, matching categories and matching names, interleaved. A phrase is only ' +
      'suggested once it has been searched `search.suggestions.minSearches` times and it carries ' +
      'nothing the PII scrubber recognises. Empty below `minPrefixLength`.',
  })
  @ApiOkResponse({ type: SuggestResponseDto })
  async suggest(
    @Query() query: SuggestQueryDto,
    @Req() request: GeoAwareRequest,
  ): Promise<SearchSuggestions> {
    return this.suggestions.suggest(query.q, query.types, request.geo?.country);
  }

  /**
   * `GET /search/trending` — what a population has been searching for.
   *
   * The same two rules as a `query` suggestion, and for the same reason: this
   * is one person's typing shown to another. `search_query_stats` carries no
   * account id in any form (PRD §12 question 67), so there is nothing here to
   * attribute and nothing to erase.
   */
  @Get('trending')
  @Public()
  @ApiOperation({
    summary: 'The most-searched phrases of the last few days.',
    description:
      'A population figure over `search.suggestions.trendingDays`, floored at ' +
      '`trendingMinSearches` and filtered through the PII scrubber. No account is attributed to ' +
      'a query, here or in the event stream.',
  })
  @ApiOkResponse({ type: TrendingResponseDto })
  async trending(@Req() request: GeoAwareRequest): Promise<SearchTrending> {
    return this.suggestions.trending(request.geo?.country);
  }

  /**
   * `POST /search/voice` — a recording becomes a search (`SRCH-2`).
   *
   * **This is the one route on this controller that is not `@Public()`**, and
   * the reason is money rather than privacy. A text search is free and
   * cacheable; a transcription is a per-call vendor charge on a unique
   * recording, so nothing about it can be cached and an anonymous route would
   * be a money faucet with no account to rate-limit. `AiThrottle` is the second
   * half — the `otp` argument applied to a different vendor. `SRCH-1`'s promise
   * that the directory is searchable logged-out is untouched: typing still works.
   *
   * It carries **no `@Requires()`** and is waived `universal` in the sweep.
   * Feature map §29 sells no tier of voice search, so a feature key would
   * refuse every account at `can()`'s `plan` step rather than gate anything —
   * P83a's rule, and `AiGateKey` writes it out.
   *
   * **The audio is never stored.** It is a request body on its way to a vendor
   * and back as a string — not a `media` upload, because everything in
   * `modules/content` is kept by design and a recording of somebody's voice is
   * the last thing that should be.
   */
  @Post('voice')
  @ApiBearerAuth()
  @AiThrottle()
  @HttpCode(HttpStatus.OK)
  // Bounded before buffering: multer refuses (413) past the ceiling the config
  // can never exceed, so memory never holds more than one allowed recording.
  @UseInterceptors(FileInterceptor('audio', VOICE_UPLOAD_OPTIONS))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Transcribe a recording, and read it as a search phrase.',
    description:
      'The **magic bytes** decide what the recording is; its name and declared content type are ' +
      'never consulted, and the formats are `upload.allowed_audio_mime_types`. The audio is ' +
      'transcribed and discarded — nothing is stored. When a natural-language prompt is ' +
      'configured the transcript is also interpreted, so one recording is one round trip.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['audio'],
      properties: { audio: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOkResponse({ type: VoiceSearchResponseDto })
  async voiceSearch(
    @CurrentUser() principal: Principal,
    @Req() request: GeoAwareRequest,
    @UploadedFile() file: { buffer?: Buffer } | undefined,
  ): Promise<VoiceSearchResult> {
    const audio = file?.buffer;
    if (audio === undefined || audio.byteLength === 0) {
      throw new BadRequestException('A recording is required in the "audio" field.');
    }

    try {
      return await this.voice.transcribe(audio, {
        userId: principal.id,
        ...(request.geo?.country === undefined ? {} : { region: request.geo.country }),
      });
    } catch (error) {
      if (!(error instanceof VoiceSearchRejectedError)) throw error;
      // Mapped by *reason* rather than by message — the arrangement
      // `products.controller.ts` records — because "turn it on", "configure a
      // vendor" and "record again" are three different things to do.
      if (error.reason === 'too_large') throw new PayloadTooLargeException(error.message);
      if (error.reason === 'unsupported_audio') {
        throw new UnsupportedMediaTypeException(error.message);
      }
      throw new ServiceUnavailableException(error.message);
    }
  }
}

/**
 * Flat query parameters → the nested shape `SearchQuerySchema` validates.
 *
 * Exported for the controller test: it is the whole of the mapping, and a
 * mistake in it is a filter silently not applied.
 *
 * `attributes` is deliberately absent — the `attr` strings can only be read
 * once the attribute catalogue says what kind each one is, which the service
 * does. `undefined` keys are omitted rather than set, because
 * `SearchQuerySchema` is `.strict()` and its refinements distinguish "absent"
 * from "present and undefined".
 */
export function shapeQuery(query: SearchQueryDto): Record<string, unknown> {
  const near =
    query.lat === undefined || query.lon === undefined
      ? undefined
      : { latitude: query.lat, longitude: query.lon };

  const bounds =
    query.north === undefined ||
    query.south === undefined ||
    query.east === undefined ||
    query.west === undefined
      ? undefined
      : { north: query.north, south: query.south, east: query.east, west: query.west };

  return omitUndefined({
    q: query.q,
    types: query.types,
    categoryIds: query.categoryIds,
    topicIds: query.topicIds,
    locationId: query.locationId,
    near,
    radiusKm: query.radiusKm,
    bounds,
    openNow: asBoolean(query.openNow),
    priceLevels: query.priceLevels,
    minRating: query.minRating,
    venueCapable: asBoolean(query.venueCapable),
    badges: query.badges,
    hasMedia: asBoolean(query.hasMedia),
    dateFrom: query.dateFrom,
    dateTo: query.dateTo,
    formats: query.formats,
    timesOfDay: query.timesOfDay,
    sort: query.sort,
    cursor: query.cursor,
    limit: query.limit,
  });
}

/**
 * `'false'` → `false`.
 *
 * Spelled out rather than `@Type(() => Boolean)`, which maps `Boolean('false')`
 * to `true` — so `?openNow=false` would mean "open now". The DTO declares these
 * as a two-value string enum for exactly this reason.
 */
function asBoolean(value: BooleanString | undefined): boolean | undefined {
  return value === undefined ? undefined : value === 'true';
}

function omitUndefined(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
}
