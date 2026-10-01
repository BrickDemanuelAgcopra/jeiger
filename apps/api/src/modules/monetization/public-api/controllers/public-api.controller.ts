/**
 * `/api/v1/public/*` — the public API itself (PDD §14: "Public API (Places-style,
 * Leads, Events, Products) exposed through the gateway with API keys, scopes,
 * metering"; P91 · `INT-1`, `MON-3`).
 *
 * Every route is `@PublicApiRoute(resource)`: `@Public()` to the JWT guard,
 * authenticated by `ApiKeyGuard` (a key or an OAuth token), scoped, limited
 * per tier and metered after the handler. Reads only — the sweep over mutating
 * routes has nothing to say about this controller. Records are masked to the
 * caller's tier; `GET /public/openapi.json` is the document for exactly that
 * mask.
 */

import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { apiScopesForOwner, publicApiOpenApiFor, type PublicApiResource } from '@jeiger/contracts';

import { ConfigStore } from '../../../config/config-store.service.js';
import { CurrentApiCaller, PublicApiRoute } from '../gateway/api-key.guard.js';
import {
  PublicEventsQueryDto,
  PublicLeadsQueryDto,
  PublicPlacesQueryDto,
  PublicProductsQueryDto,
  PublicRecordPageResponse,
  PublicRecordParamDto,
  PublicRecordResponse,
} from '../public-api.dto.js';
import { translatePublicApiError } from '../public-api.errors.js';
import { ownerOf } from '../public-api.owner.js';
import type { ApiCaller } from '../public-api.types.js';
import {
  PublicResourcesService,
  type PublicListPage,
} from '../resources/public-resources.service.js';

const NOT_FOUND = { description: 'No such record, or not one this credential may read.' };
const MASKED =
  'Each record carries `id` and the fields the tier includes; a field the tier does not include is ' +
  'absent, never `null`. `GET /public/openapi.json` describes exactly this tier.';

@ApiTags('public-api')
@Controller({ path: 'public', version: '1' })
export class PublicApiController {
  constructor(
    private readonly resources: PublicResourcesService,
    private readonly config: ConfigStore,
  ) {}

  @Get('openapi.json')
  @PublicApiRoute(null)
  @ApiOperation({
    summary: 'The OpenAPI document for the caller’s tier.',
    description: 'Only the resources and fields this tier includes. Not metered.',
  })
  @ApiOkResponse({ description: 'An OpenAPI 3.0 document.' })
  async document(@CurrentApiCaller() caller: ApiCaller): Promise<Record<string, unknown>> {
    const base = await this.config.get('public_api.base_url');
    // P100h · the tier as this owner may hold it: a network's document has no leads (q922).
    const holdable = apiScopesForOwner(ownerOf(caller.application).type);
    const plan = {
      ...caller.plan,
      scopes: caller.plan.scopes.filter((scope) => holdable.includes(scope)),
    };
    return publicApiOpenApiFor(plan, {
      serverUrl: `${base.replace(/\/+$/u, '')}/api/v1/public`,
      version: caller.application.apiVersion,
      ceilings: { places: await this.config.get('business.api_fields') },
    });
  }

  /* ----------------------------------------------------------------- places */

  @Get('places')
  @PublicApiRoute('places')
  @ApiOperation({ summary: 'Published listings, by id.', description: MASKED })
  @ApiOkResponse({ type: PublicRecordPageResponse })
  async places(
    @CurrentApiCaller() caller: ApiCaller,
    @Query() query: PublicPlacesQueryDto,
  ): Promise<PublicListPage<'places'>> {
    return this.list(caller, 'places', query);
  }

  @Get('places/:id')
  @PublicApiRoute('places')
  @ApiOperation({ summary: 'One published listing.', description: MASKED })
  @ApiOkResponse({ type: PublicRecordResponse })
  @ApiNotFoundResponse(NOT_FOUND)
  async place(@CurrentApiCaller() caller: ApiCaller, @Param() params: PublicRecordParamDto) {
    return this.one(caller, 'places', params.id);
  }

  /* ----------------------------------------------------------------- events */

  @Get('events')
  @PublicApiRoute('events')
  @ApiOperation({
    summary: 'Public events, published or cancelled, by id.',
    description: `${MASKED} A page may hold fewer than \`limit\` records while \`nextCursor\` is set.`,
  })
  @ApiOkResponse({ type: PublicRecordPageResponse })
  async events(
    @CurrentApiCaller() caller: ApiCaller,
    @Query() query: PublicEventsQueryDto,
  ): Promise<PublicListPage<'events'>> {
    return this.list(caller, 'events', query);
  }

  @Get('events/:id')
  @PublicApiRoute('events')
  @ApiOperation({ summary: 'One public event.', description: MASKED })
  @ApiOkResponse({ type: PublicRecordResponse })
  @ApiNotFoundResponse(NOT_FOUND)
  async event(@CurrentApiCaller() caller: ApiCaller, @Param() params: PublicRecordParamDto) {
    return this.one(caller, 'events', params.id);
  }

  /* --------------------------------------------------------------- products */

  @Get('products')
  @PublicApiRoute('products')
  @ApiOperation({ summary: 'Active products of published listings, by id.', description: MASKED })
  @ApiOkResponse({ type: PublicRecordPageResponse })
  async products(
    @CurrentApiCaller() caller: ApiCaller,
    @Query() query: PublicProductsQueryDto,
  ): Promise<PublicListPage<'products'>> {
    return this.list(caller, 'products', query);
  }

  @Get('products/:id')
  @PublicApiRoute('products')
  @ApiOperation({ summary: 'One active product.', description: MASKED })
  @ApiOkResponse({ type: PublicRecordResponse })
  @ApiNotFoundResponse(NOT_FOUND)
  async product(@CurrentApiCaller() caller: ApiCaller, @Param() params: PublicRecordParamDto) {
    return this.one(caller, 'products', params.id);
  }

  /* ------------------------------------------------------------------ leads */

  @Get('leads')
  @PublicApiRoute('leads')
  @ApiOperation({
    summary: 'The calling application’s own business’s leads, by id.',
    description: `${MASKED} Reading a lead does not mark it viewed.`,
  })
  @ApiOkResponse({ type: PublicRecordPageResponse })
  async leads(
    @CurrentApiCaller() caller: ApiCaller,
    @Query() query: PublicLeadsQueryDto,
  ): Promise<PublicListPage<'leads'>> {
    return this.list(caller, 'leads', query);
  }

  @Get('leads/:id')
  @PublicApiRoute('leads')
  @ApiOperation({ summary: 'One of the business’s own leads.', description: MASKED })
  @ApiOkResponse({ type: PublicRecordResponse })
  @ApiNotFoundResponse(NOT_FOUND)
  async lead(@CurrentApiCaller() caller: ApiCaller, @Param() params: PublicRecordParamDto) {
    return this.one(caller, 'leads', params.id);
  }

  private async list<R extends PublicApiResource>(
    caller: ApiCaller,
    resource: R,
    query: object,
  ): Promise<PublicListPage<R>> {
    return translatePublicApiError(async () => this.resources.list(caller, resource, query));
  }

  private async one<R extends PublicApiResource>(caller: ApiCaller, resource: R, id: string) {
    return translatePublicApiError(async () => this.resources.get(caller, resource, id));
  }
}
