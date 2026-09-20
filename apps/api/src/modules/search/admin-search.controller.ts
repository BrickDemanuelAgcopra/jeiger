/* oxlint-disable no-await-in-loop -- the settings write applies at most six
   `ConfigStore.set` calls in order, each of which takes a `FOR UPDATE` lock and
   writes an audit row. Running them concurrently would interleave six
   transactions on one table for no gain, and would make the audit order
   non-deterministic. */
/**
 * `/admin/search` — feature map §5's Super Admin column and §40's
 * *Discovery ├ Search ├ Filters ├ Featured*.
 *
 * **Every route carries `@AdminOnly()` *and* names a permission**, which is the
 * rule `admin-routes.e2e.test.ts` sweeps the shipped router for. Reads take
 * `permission.search.read` — non-mutating, so the Read-only Auditor and the
 * Analytics role both hold it — and every write takes `permission.search.edit`,
 * which neither does.
 *
 * ## The settings are written through `ConfigStore`, not beside it
 *
 * Synonyms, typo tolerance, index rules and the rest are `config` rows, and
 * `ConfigStore.set` is what validates a value against the catalogue and writes
 * the `admin_audit` row. A second writer here would be the same settings edited
 * in two places with two audit actions — the argument
 * `AdminProductsController` records about image policies.
 *
 * What this route adds is the *shape* of the console: one read that resolves
 * all six, and one write that takes all six, so a Discovery screen is one
 * request rather than six `/admin/config` calls whose keys it has to know.
 *
 * ## A reindex is enqueued, never run here
 *
 * A rebuild walks every row of a table and writes every document. PDD §16 gives
 * the `indexer` an image precisely so that work does not happen on the thread
 * meant to be answering a request, and a 30-minute HTTP request is not a thing
 * to offer an administrator. The route audits the decision, enqueues the job
 * and returns its id.
 *
 * The reason is **required**, for the reason an impersonation's is: a
 * cluster-wide operation with no stated cause is one nobody can explain
 * afterwards.
 *
 * ## Two operations, because two settings need two different things
 *
 * `POST reindex` refreshes the documents **in** the live index. `POST rebuild`
 * (P83b) builds a new index with the mapping as configured now and moves the
 * alias onto it. Which one an administrator needs is decided by *what they
 * changed*, and the distinction is not one a console should have to work out:
 *
 * | changed                                        | needs     |
 * | ---------------------------------------------- | --------- |
 * | a taxonomy label, a listing, nothing in particular | reindex   |
 * | `search.synonyms` (analyzers are index settings)   | rebuild   |
 * | `search.vector` (the mapping gains a field)        | rebuild   |
 *
 * The third row is the dangerous one. A `dynamic: 'strict'` mapping **rejects
 * the whole document** when it carries a field the mapping lacks — so turning
 * `search.vector` on and running a *reindex* would not merely fail to add
 * vectors, it would stop indexing every document the embedder touched. The
 * response to the settings write says which operation is now outstanding rather
 * than leaving an operator to know.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  SEARCH_ENTITY_TYPES,
  type SearchAnalyticsSummary,
  type SearchEntityType,
} from '@jeiger/contracts';

import { QueueService } from '../../infra/queue/queue.service.js';
import { AuditService } from '../config/audit.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../config/config-store.types.js';
import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { SearchAnalyticsService } from './analytics/search-analytics.service.js';
import {
  FeaturedSlotRejectedError,
  FeaturedSlotService,
} from './featured/featured-slot.service.js';
import {
  AnalyticsRangeQueryDto,
  FeaturedSlotResponse,
  FeaturedSlotWriteDto,
  ReindexAcceptedResponse,
  ReindexRequestDto,
  SearchAnalyticsResponse,
  SearchSettingsResponse,
  SlotListQueryDto,
  SlotParamDto,
  UpdateSearchSettingsDto,
} from './dto/admin-search.dto.js';
import {
  INDEXER_JOBS,
  SEARCH_AUDIT_ACTIONS,
  SEARCH_ENTITY_TYPES_AUDIT,
} from './search.constants.js';

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/search', version: '1' })
export class AdminSearchController {
  constructor(
    private readonly config: ConfigStore,
    private readonly slots: FeaturedSlotService,
    private readonly analytics: SearchAnalyticsService,
    private readonly queues: QueueService,
    private readonly audit: AuditService,
  ) {}

  /* -------------------------------------------------------------- settings */

  @Get('settings')
  @RequiresPermission('permission.search.read')
  @ApiOperation({
    summary: 'The search engine settings, resolved.',
    description:
      'Synonyms, typo tolerance, index rules, the semantic-search switch and the two numbers ' +
      'behind sponsored slots and the open-now horizon.',
  })
  @ApiOkResponse({ type: SearchSettingsResponse })
  async settings(): Promise<SearchSettingsResponse> {
    const [
      synonyms,
      typoTolerance,
      indexRules,
      vector,
      featuredSlotsMax,
      openNowHorizonDays,
      hybrid,
      naturalLanguage,
      voice,
      suggestions,
      rankingScales,
    ] = await Promise.all([
      this.config.get('search.synonyms'),
      this.config.get('search.typo_tolerance'),
      this.config.get('search.index_rules'),
      this.config.get('search.vector'),
      this.config.get('search.featured_slots_max'),
      this.config.get('search.open_now_horizon_days'),
      this.config.get('search.hybrid'),
      this.config.get('search.nl'),
      this.config.get('search.voice'),
      this.config.get('search.suggestions'),
      this.config.get('ranking.scales'),
    ]);

    /*
     * `SRCH-4`'s weights are the one setting on this screen that may legitimately
     * have no value, so they are read separately and answered as `null` rather
     * than taking the whole Discovery console down with a 500 — the posture
     * `AdminAdsController` takes for `ads.weights`, which has the same shape and
     * the same reason for having no default.
     */
    const rankingWeights = await this.rankingWeights();

    return {
      synonyms,
      typoTolerance,
      indexRules,
      vector,
      featuredSlotsMax,
      openNowHorizonDays,
      hybrid,
      naturalLanguage,
      voice,
      suggestions,
      rankingWeights,
      rankingScales,
    };
  }

  /** `ranking.weights`, or `null` when nobody has set them. */
  private async rankingWeights(): Promise<SearchSettingsResponse['rankingWeights']> {
    try {
      return await this.config.get('ranking.weights');
    } catch (error) {
      if (error instanceof ConfigValueUnavailableError) return null;
      throw error;
    }
  }

  /**
   * Change one or more of them.
   *
   * Each present field is one `ConfigStore.set` at **global** scope, which is
   * the scope the catalogue declares for all six: an analyzer belongs to an
   * index and there is one index per deployment, so a per-region synonym list
   * would be a setting with nowhere to take effect. A region override is still
   * writable through `/admin/config` for the two keys whose catalogue entry
   * says `region`.
   *
   * Changing `search.synonyms` does **not** rebuild the index — analyzers are
   * index settings, so an existing index keeps the analyzer it was created
   * with. The response says so rather than the caller having to know.
   */
  @Put('settings')
  @RequiresPermission('permission.search.edit')
  @ApiOperation({
    summary: 'Edit the search engine settings.',
    description:
      'Written through the config module, so each change is validated against the catalogue and ' +
      'audited. A synonym change needs a reindex before it takes effect.',
  })
  @ApiOkResponse({ type: SearchSettingsResponse })
  async updateSettings(
    @CurrentUser() principal: Principal,
    @Body() body: UpdateSearchSettingsDto,
  ): Promise<SearchSettingsResponse> {
    const writes: [Parameters<ConfigStore['set']>[0], unknown][] = [];

    if (body.synonyms !== undefined) writes.push(['search.synonyms', body.synonyms]);
    if (body.typoTolerance !== undefined) {
      writes.push(['search.typo_tolerance', { ...body.typoTolerance }]);
    }
    if (body.indexRules !== undefined) writes.push(['search.index_rules', { ...body.indexRules }]);
    if (body.vector !== undefined) writes.push(['search.vector', { ...body.vector }]);
    if (body.featuredSlotsMax !== undefined) {
      writes.push(['search.featured_slots_max', body.featuredSlotsMax]);
    }
    if (body.openNowHorizonDays !== undefined) {
      writes.push(['search.open_now_horizon_days', body.openNowHorizonDays]);
    }
    /*
     * P83b. Spread rather than passed through, because `ConfigStore.set` parses
     * the value against the catalogue with `.strict()` and a `class-transformer`
     * instance carries its prototype — the shape `typoTolerance` and
     * `indexRules` above are already spread for.
     */
    if (body.hybrid !== undefined) {
      writes.push(['search.hybrid', { ...body.hybrid, weights: { ...body.hybrid.weights } }]);
    }
    if (body.naturalLanguage !== undefined) {
      writes.push(['search.nl', { ...body.naturalLanguage }]);
    }
    if (body.voice !== undefined) writes.push(['search.voice', { ...body.voice }]);
    if (body.suggestions !== undefined) {
      writes.push(['search.suggestions', { ...body.suggestions }]);
    }
    // P83c. Spread for the reason the four above are: `ConfigStore.set` parses
    // against a `.strict()` catalogue schema, and a `class-transformer` instance
    // carries its prototype.
    if (body.rankingWeights !== undefined) {
      writes.push(['ranking.weights', { ...body.rankingWeights }]);
    }
    if (body.rankingScales !== undefined) {
      writes.push(['ranking.scales', { ...body.rankingScales }]);
    }

    if (writes.length === 0) {
      throw new BadRequestException('Name at least one setting to change.');
    }

    for (const [key, value] of writes) {
      await this.config.set(key, 'global', value, principal.id);
    }

    return this.settings();
  }

  /* --------------------------------------------------------- featured slots */

  @Get('featured-slots')
  @RequiresPermission('permission.search.read')
  @ApiOperation({ summary: 'Every editorial sponsored slot.' })
  @ApiOkResponse({ type: [FeaturedSlotResponse] })
  async listSlots(@Query() query: SlotListQueryDto): Promise<FeaturedSlotResponse[]> {
    return this.slots.list(query.entityType);
  }

  @Post('featured-slots')
  @RequiresPermission('permission.search.edit')
  @ApiOperation({
    summary: 'Pin a result.',
    description:
      'A null scope means any: a slot with no query, category or location is pinned on every ' +
      'search of its type. Results pinned this way carry `sponsored: true`.',
  })
  @ApiOkResponse({ type: FeaturedSlotResponse })
  async createSlot(
    @CurrentUser() principal: Principal,
    @Body() body: FeaturedSlotWriteDto,
  ): Promise<FeaturedSlotResponse> {
    return translateSlot(async () => this.slots.create(toSlotWrite(body), principal.id));
  }

  @Put('featured-slots/:slotId')
  @RequiresPermission('permission.search.edit')
  @ApiOperation({ summary: 'Change a pinned result.' })
  @ApiOkResponse({ type: FeaturedSlotResponse })
  async updateSlot(
    @CurrentUser() principal: Principal,
    @Param() params: SlotParamDto,
    @Body() body: FeaturedSlotWriteDto,
  ): Promise<FeaturedSlotResponse> {
    return translateSlot(async () =>
      this.slots.update(params.slotId, toSlotWrite(body), principal.id),
    );
  }

  @Delete('featured-slots/:slotId')
  @RequiresPermission('permission.search.edit')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Unpin a result.' })
  @ApiNoContentResponse()
  async deleteSlot(
    @CurrentUser() principal: Principal,
    @Param() params: SlotParamDto,
  ): Promise<void> {
    await translateSlot(async () => this.slots.remove(params.slotId, principal.id));
  }

  /* ---------------------------------------------------------------- reindex */

  @Post('reindex')
  @RequiresPermission('permission.search.edit')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Rebuild one or more search indexes.',
    description:
      'Enqueued on the `indexer` queue and drained by the indexer deployable. Safe to run at any ' +
      'time: documents are upserted and only what the run did not write is removed, so the index ' +
      'stays serving throughout. Required after a synonym change or a taxonomy rename.',
  })
  @ApiAcceptedResponse({ type: ReindexAcceptedResponse })
  async reindex(
    @CurrentUser() principal: Principal,
    @Body() body: ReindexRequestDto,
  ): Promise<ReindexAcceptedResponse> {
    const indexes: SearchEntityType[] = body.indexes ?? [...SEARCH_ENTITY_TYPES];

    // Audited before the job is enqueued, so a decision that was made is
    // recorded even if the queue is unreachable — the opposite order would
    // leave a rebuild running with nothing saying who asked for it.
    await this.audit.record({
      actorId: principal.id,
      action: SEARCH_AUDIT_ACTIONS.reindex,
      entityType: SEARCH_ENTITY_TYPES_AUDIT.index,
      entityId: indexes.join(','),
      before: null,
      after: { indexes, reason: body.reason },
    });

    const job = await this.queues.add('indexer', INDEXER_JOBS.reindex, { indexes });
    return { jobId: String(job.id ?? ''), indexes };
  }

  @Post('rebuild')
  @RequiresPermission('permission.search.edit')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Replace one or more search indexes with a new one built from the current mapping.',
    description:
      'What a `search.synonyms` or `search.vector` change needs, and what a reindex cannot do: ' +
      'neither an analyzer nor a mapping can be altered on a live index. A new index is built ' +
      'with the settings as they are now, change-data capture dual-writes into it throughout, ' +
      'and the alias moves onto it in one atomic step at the end. Search stays complete the whole ' +
      'time, and a failure leaves the alias exactly where it was. Not retried: a rebuild is not ' +
      'idempotent, so a failed one is dead-lettered for an operator to decide about.',
  })
  @ApiAcceptedResponse({ type: ReindexAcceptedResponse })
  async rebuild(
    @CurrentUser() principal: Principal,
    @Body() body: ReindexRequestDto,
  ): Promise<ReindexAcceptedResponse> {
    const indexes: SearchEntityType[] = body.indexes ?? [...SEARCH_ENTITY_TYPES];

    await this.audit.record({
      actorId: principal.id,
      action: SEARCH_AUDIT_ACTIONS.rebuild,
      entityType: SEARCH_ENTITY_TYPES_AUDIT.index,
      entityId: indexes.join(','),
      before: null,
      after: { indexes, reason: body.reason },
    });

    const job = await this.queues.add('indexer', INDEXER_JOBS.rebuild, { indexes });
    return { jobId: String(job.id ?? ''), indexes };
  }

  /* -------------------------------------------------------------- analytics */

  @Get('analytics')
  @RequiresPermission('permission.search.read')
  @ApiOperation({
    summary: 'What people searched for, and what found nothing.',
    description:
      'Counts of searches by normalised query over a date range. A population figure: no account ' +
      'is attributed to a query, here or in the event stream.',
  })
  @ApiOkResponse({ type: SearchAnalyticsResponse })
  async searchAnalytics(@Query() query: AnalyticsRangeQueryDto): Promise<SearchAnalyticsSummary> {
    if (query.from > query.to) {
      throw new BadRequestException('`from` is on or before `to`.');
    }
    return this.analytics.summary(query.from, query.to);
  }
}

/** The DTO as the service takes it — `undefined` and `null` both mean "any". */
function toSlotWrite(body: FeaturedSlotWriteDto) {
  return {
    entityType: body.entityType,
    entityId: body.entityId,
    query: body.query ?? null,
    categoryId: body.categoryId ?? null,
    locationId: body.locationId ?? null,
    position: body.position ?? 0,
    startsAt: body.startsAt ?? null,
    endsAt: body.endsAt ?? null,
    note: body.note,
  };
}

/**
 * Domain refusals to HTTP.
 *
 * In one place rather than a `try` per handler, and mapped by *reason* rather
 * than by message — the arrangement `products.controller.ts` records.
 */
async function translateSlot<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof FeaturedSlotRejectedError) throw new NotFoundException(error.message);
    throw error;
  }
}
