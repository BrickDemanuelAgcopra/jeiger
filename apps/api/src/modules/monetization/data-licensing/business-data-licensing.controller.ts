/**
 * `/api/v1/businesses/:businessId/datasets` and `…/data-licences` — a business
 * licensing anonymised data (TASK-106d · `MON-3`; feature map §39 "Data
 * licensing": Enterprises "Request dataset / license"; the dashboard is
 * TASK-106g).
 *
 * Permissions (PRD §12 q1121):
 *
 * - **Requesting, accepting and withdrawing**, and **asking for this period's
 *   release** (a write, and what a feed is billed per period by TASK-106j),
 *   commit the business's money, so they are `permission.billing.manage` (the
 *   q1100 reasoning).
 * - **Reading the catalogue, the licences and the releases, and downloading a
 *   release** are the business's analytics:
 *   `permission.business.analytics`, held by the owner, administrators,
 *   managers and the marketing role (feature map §38).
 *
 * No `@Requires()`: §29's matrix sells no tier of data licensing (q543's
 * shape), so the `data_licensing` flag is asked in the services at the acts
 * that begin something — a request, an acceptance and a new release.
 * Withdrawing and reading are never gated: a switch turned off must not trap a
 * request open or hide what was already delivered.
 */

import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  DataLicenceRequestSchema,
  dataReleaseCsv,
  type DataLicence,
  type DataLicenceList,
  type DataRelease,
  type DataReleaseContent,
  type DataReleaseList,
  type Dataset,
  type DatasetList,
} from '@jeiger/contracts';

import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { DataLicencesService } from './data-licences.service.js';
import { DATA_LICENSING_DEFAULT_PAGE } from './data-licensing.constants.js';
import {
  BusinessDatasetParamDto,
  BusinessIdParamDto,
  BusinessLicenceParamDto,
  BusinessReleaseParamDto,
  DataLicenceRequestDto,
  PageQueryDto,
} from './data-licensing.dto.js';
import { parse, run } from './data-licensing.http.js';
import { DataReleasesService } from './data-releases.service.js';
import { DatasetsService } from './datasets.service.js';

const BILLING = 'permission.billing.manage' as const;
const ANALYTICS = 'permission.business.analytics' as const;
const SCOPE = { scopeParam: 'businessId' } as const;

const page = (query: PageQueryDto) => ({
  after: query.after ?? null,
  limit: query.limit ?? DATA_LICENSING_DEFAULT_PAGE,
});

@ApiTags('businesses/data-licensing')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId', version: '1' })
export class BusinessDataLicensingController {
  constructor(
    private readonly datasets: DatasetsService,
    private readonly licences: DataLicencesService,
    private readonly releases: DataReleasesService,
  ) {}

  /* ---------------------------------------------------------------- catalogue */

  @Get('datasets')
  @RequiresPermission(ANALYTICS, SCOPE)
  @ApiOperation({ summary: 'The published dataset catalogue.' })
  @ApiOkResponse({ description: 'A `DatasetList`.' })
  async catalogue(@Query() query: PageQueryDto): Promise<DatasetList> {
    return this.datasets.catalogue(page(query));
  }

  @Get('datasets/:datasetId')
  @RequiresPermission(ANALYTICS, SCOPE)
  @ApiOperation({ summary: 'One published dataset: what it holds and its k.' })
  @ApiOkResponse({ description: 'A `Dataset`.' })
  @ApiNotFoundResponse({ description: 'No such published dataset.' })
  async dataset(@Param() params: BusinessDatasetParamDto): Promise<Dataset> {
    return run(() => this.datasets.published(params.datasetId));
  }

  /* ---------------------------------------------------------------- licences */

  @Get('data-licences')
  @RequiresPermission(ANALYTICS, SCOPE)
  @ApiOperation({ summary: 'This business’s data licences and requests, newest first.' })
  @ApiOkResponse({ description: 'A `DataLicenceList`.' })
  async licenceList(
    @Param() params: BusinessIdParamDto,
    @Query() query: PageQueryDto,
  ): Promise<DataLicenceList> {
    return this.licences.listForBusiness(params.businessId, page(query));
  }

  @Post('data-licences')
  @RequiresPermission(BILLING, SCOPE)
  @ApiOperation({ summary: 'Ask for a licence to a published dataset.' })
  @ApiCreatedResponse({ description: 'The `DataLicence`, `requested`.' })
  @ApiBadRequestResponse({ description: 'Not a request (`fieldErrors`).' })
  @ApiForbiddenResponse({ description: 'Data licensing is switched off (`reason: flag`).' })
  @ApiNotFoundResponse({ description: 'No such business or dataset.' })
  @ApiConflictResponse({ description: '`not_published` or `already_licensed`.' })
  async request(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessIdParamDto,
    @Body() body: DataLicenceRequestDto,
  ): Promise<DataLicence> {
    const input = parse(DataLicenceRequestSchema, body);
    return run(() => this.licences.request(params.businessId, input, principal.id));
  }

  @Get('data-licences/:licenceId')
  @RequiresPermission(ANALYTICS, SCOPE)
  @ApiOperation({ summary: 'One of this business’s licences, with the terms on offer or agreed.' })
  @ApiOkResponse({ description: 'A `DataLicence`.' })
  @ApiNotFoundResponse({ description: 'No such licence for this business.' })
  async licence(@Param() params: BusinessLicenceParamDto): Promise<DataLicence> {
    return run(() => this.licences.getForBusiness(params.businessId, params.licenceId));
  }

  @Post('data-licences/:licenceId/accept')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(BILLING, SCOPE)
  @ApiOperation({ summary: 'Accept the terms offered; the licence becomes active.' })
  @ApiOkResponse({ description: 'The `DataLicence`, `active`.' })
  @ApiForbiddenResponse({ description: 'Data licensing is switched off (`reason: flag`).' })
  @ApiNotFoundResponse({ description: 'No such licence for this business.' })
  @ApiConflictResponse({ description: '`invalid_transition` or `not_published`.' })
  async accept(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessLicenceParamDto,
  ): Promise<DataLicence> {
    return run(() => this.licences.accept(params.businessId, params.licenceId, principal.id));
  }

  @Post('data-licences/:licenceId/withdraw')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(BILLING, SCOPE)
  @ApiOperation({ summary: 'Withdraw a request or decline an offer before accepting it.' })
  @ApiOkResponse({ description: 'The `DataLicence`, `withdrawn`.' })
  @ApiNotFoundResponse({ description: 'No such licence for this business.' })
  @ApiConflictResponse({ description: '`invalid_transition`.' })
  async withdraw(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessLicenceParamDto,
  ): Promise<DataLicence> {
    return run(() => this.licences.withdraw(params.businessId, params.licenceId, principal.id));
  }

  /* ---------------------------------------------------------------- releases */

  @Get('data-licences/:licenceId/releases')
  @RequiresPermission(ANALYTICS, SCOPE)
  @ApiOperation({ summary: 'The releases delivered under this licence, newest first.' })
  @ApiOkResponse({ description: 'A `DataReleaseList`.' })
  @ApiNotFoundResponse({ description: 'No such licence for this business.' })
  async releaseList(
    @Param() params: BusinessLicenceParamDto,
    @Query() query: PageQueryDto,
  ): Promise<DataReleaseList> {
    return run(() =>
      this.releases.listForBusiness(params.businessId, params.licenceId, page(query)),
    );
  }

  @Post('data-licences/:licenceId/releases')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(BILLING, SCOPE)
  @ApiOperation({
    summary: 'The current period’s release: made by the first ask in the period, the same after.',
  })
  @ApiOkResponse({ description: 'A `DataRelease` (its rows are read separately).' })
  @ApiForbiddenResponse({ description: 'Data licensing is switched off (`reason: flag`).' })
  @ApiNotFoundResponse({ description: 'No such licence for this business.' })
  @ApiConflictResponse({ description: '`not_in_force` or `too_large`.' })
  @ApiServiceUnavailableResponse({ description: '`not_configured` or `source_unavailable`.' })
  async deliver(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessLicenceParamDto,
  ): Promise<DataRelease> {
    return run(() => this.releases.deliver(params.businessId, params.licenceId, principal.id));
  }

  @Get('data-licences/:licenceId/releases/:releaseId')
  @RequiresPermission(ANALYTICS, SCOPE)
  @Header('Cache-Control', 'no-store, private')
  @ApiOperation({ summary: 'A release’s table as JSON. Each read is recorded.' })
  @ApiOkResponse({ description: 'A `DataReleaseContent`.' })
  @ApiNotFoundResponse({ description: 'No such release under this business’s licence.' })
  async content(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessReleaseParamDto,
  ): Promise<DataReleaseContent> {
    return run(() =>
      this.releases.content(
        params.businessId,
        params.licenceId,
        params.releaseId,
        principal.id,
        'json',
      ),
    );
  }

  @Get('data-licences/:licenceId/releases/:releaseId/csv')
  @RequiresPermission(ANALYTICS, SCOPE)
  @Header('Cache-Control', 'no-store, private')
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'A release’s table as CSV. Each read is recorded.' })
  @ApiOkResponse({ description: 'A `text/csv` attachment.' })
  @ApiNotFoundResponse({ description: 'No such release under this business’s licence.' })
  async csv(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessReleaseParamDto,
  ): Promise<StreamableFile> {
    return run(async () => {
      const content = await this.releases.content(
        params.businessId,
        params.licenceId,
        params.releaseId,
        principal.id,
        'csv',
      );
      const bytes = Buffer.from(dataReleaseCsv(content), 'utf8');
      return new StreamableFile(bytes, {
        type: 'text/csv; charset=utf-8',
        disposition: `attachment; filename="release-${content.release.period}.csv"`,
        length: bytes.length,
      });
    });
  }
}
