/**
 * `/api/v1/admin/datasets` and `/admin/data-licences` — the dataset catalogue,
 * licence terms and the delivery audit (TASK-106d · `MON-3`; feature map §39
 * "Dataset catalog, licensing terms, anonymization & consent rules, delivery
 * (feed/export), license invoicing, audit"; §40 Monetization ▸ Data
 * Licensing; the console is TASK-106m).
 *
 * Permissions (PRD §12 q1121): reading is `permission.plan.read`, the fee
 * schedule's read; every write commits JEIGER to delivering data about people
 * on terms somebody pays for, so it is finance's (`permission.finance.manage`),
 * the affiliate registry's write. The anonymisation and consent rules are
 * `config` rows (`data_licensing.k_min`, `data_licensing.consent_basis`),
 * edited where every other rule is. Every write is audited in its own
 * transaction. No `@Requires()`: these are internal routes (the `/admin/flags`
 * reasoning).
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  DataLicenceDecisionSchema,
  DataLicenceOfferSchema,
  DatasetTransitionSchema,
  DatasetWriteSchema,
  type AdminDataLicence,
  type AdminDataLicenceInvoice,
  type AdminDataLicenceInvoiceList,
  type AdminDataLicenceList,
  type AdminDataset,
  type AdminDatasetList,
  type DataReleaseDownloadList,
  type DataReleaseList,
  type DatasetPreview,
  type DatasetSourceList,
} from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { DataLicenceInvoicesService } from './billing/data-licence-invoices.service.js';
import { DataLicencesService } from './data-licences.service.js';
import { DATA_LICENSING_DEFAULT_PAGE } from './data-licensing.constants.js';
import {
  DataLicenceDecisionDto,
  DataLicenceOfferDto,
  DatasetIdParamDto,
  DatasetListQueryDto,
  DatasetTransitionDto,
  DatasetWriteDto,
  InvoiceIdParamDto,
  InvoiceListQueryDto,
  LicenceIdParamDto,
  LicenceListQueryDto,
  PageQueryDto,
} from './data-licensing.dto.js';
import { parse, run } from './data-licensing.http.js';
import { DataReleasesService } from './data-releases.service.js';
import { DatasetsService } from './datasets.service.js';

const READ = 'permission.plan.read' as const;
const WRITE = 'permission.finance.manage' as const;

const page = (query: PageQueryDto) => ({
  after: query.after ?? null,
  limit: query.limit ?? DATA_LICENSING_DEFAULT_PAGE,
});

@ApiTags('admin/data-licensing')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin', version: '1' })
export class AdminDataLicensingController {
  constructor(
    private readonly datasets: DatasetsService,
    private readonly licences: DataLicencesService,
    private readonly releases: DataReleasesService,
    private readonly invoices: DataLicenceInvoicesService,
  ) {}

  /* ---------------------------------------------------------------- datasets */

  @Get('dataset-sources')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'The sources registered in this process and the columns they offer.' })
  @ApiOkResponse({ description: 'A `DatasetSourceList`.' })
  sources(): DatasetSourceList {
    return { items: this.datasets.sources() };
  }

  @Get('datasets')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'The dataset catalogue, every status, newest first.' })
  @ApiOkResponse({ description: 'An `AdminDatasetList`.' })
  async datasetList(@Query() query: DatasetListQueryDto): Promise<AdminDatasetList> {
    return this.datasets.list({ status: query.status ?? null, ...page(query) });
  }

  @Post('datasets')
  @RequiresPermission(WRITE)
  @ApiOperation({ summary: 'Define a dataset over a registered source (`draft`).' })
  @ApiCreatedResponse({ description: 'The `AdminDataset`.' })
  @ApiBadRequestResponse({ description: 'Not a dataset, or a column its source lacks.' })
  @ApiConflictResponse({ description: '`duplicate_key`.' })
  @ApiServiceUnavailableResponse({ description: '`source_unavailable`.' })
  async createDataset(
    @CurrentUser() principal: Principal,
    @Body() body: DatasetWriteDto,
  ): Promise<AdminDataset> {
    const input = parse(DatasetWriteSchema, body);
    return run(() => this.datasets.create(input, principal.id));
  }

  @Get('datasets/:datasetId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One dataset.' })
  @ApiOkResponse({ description: 'An `AdminDataset`.' })
  @ApiNotFoundResponse({ description: 'No such dataset.' })
  async dataset(@Param() params: DatasetIdParamDto): Promise<AdminDataset> {
    return run(() => this.datasets.get(params.datasetId));
  }

  @Put('datasets/:datasetId')
  @RequiresPermission(WRITE)
  @ApiOperation({ summary: 'Rewrite a draft dataset.' })
  @ApiOkResponse({ description: 'The `AdminDataset`.' })
  @ApiNotFoundResponse({ description: 'No such dataset.' })
  @ApiConflictResponse({ description: '`not_published` (not a draft) or `duplicate_key`.' })
  async updateDataset(
    @CurrentUser() principal: Principal,
    @Param() params: DatasetIdParamDto,
    @Body() body: DatasetWriteDto,
  ): Promise<AdminDataset> {
    const input = parse(DatasetWriteSchema, body);
    return run(() => this.datasets.update(params.datasetId, input, principal.id));
  }

  @Post('datasets/:datasetId/transition')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(WRITE)
  @ApiOperation({ summary: 'Publish or retire a dataset.' })
  @ApiOkResponse({ description: 'The `AdminDataset`.' })
  @ApiNotFoundResponse({ description: 'No such dataset.' })
  @ApiConflictResponse({ description: '`invalid_transition`.' })
  async transitionDataset(
    @CurrentUser() principal: Principal,
    @Param() params: DatasetIdParamDto,
    @Body() body: DatasetTransitionDto,
  ): Promise<AdminDataset> {
    const input = parse(DatasetTransitionSchema, body);
    return run(() => this.datasets.transition(params.datasetId, input, principal.id));
  }

  @Get('datasets/:datasetId/preview')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'What a release made now would hold: k, rows, withheld cells — never the rows.',
  })
  @ApiOkResponse({ description: 'A `DatasetPreview`.' })
  @ApiNotFoundResponse({ description: 'No such dataset.' })
  @ApiConflictResponse({ description: '`too_large`.' })
  @ApiServiceUnavailableResponse({ description: '`not_configured` or `source_unavailable`.' })
  async preview(@Param() params: DatasetIdParamDto): Promise<DatasetPreview> {
    return run(() => this.datasets.preview(params.datasetId));
  }

  /* ---------------------------------------------------------------- licences */

  @Get('data-licences')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Every licence and request, newest first.' })
  @ApiOkResponse({ description: 'An `AdminDataLicenceList`.' })
  async licenceList(@Query() query: LicenceListQueryDto): Promise<AdminDataLicenceList> {
    return this.licences.list({
      businessId: query.businessId ?? null,
      datasetId: query.datasetId ?? null,
      status: query.status ?? null,
      ...page(query),
    });
  }

  @Get('data-licences/:licenceId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One licence, with who asked, offered, accepted and decided.' })
  @ApiOkResponse({ description: 'An `AdminDataLicence`.' })
  @ApiNotFoundResponse({ description: 'No such licence.' })
  async licence(@Param() params: LicenceIdParamDto): Promise<AdminDataLicence> {
    return run(() => this.licences.get(params.licenceId));
  }

  @Post('data-licences/:licenceId/offer')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(WRITE)
  @ApiOperation({ summary: 'Offer terms on a request (or replace an offer not yet accepted).' })
  @ApiOkResponse({ description: 'The `AdminDataLicence`, `offered`.' })
  @ApiBadRequestResponse({ description: 'Not an offer (`fieldErrors`).' })
  @ApiNotFoundResponse({ description: 'No such licence.' })
  @ApiConflictResponse({ description: '`invalid_transition` or `not_published`.' })
  async offer(
    @CurrentUser() principal: Principal,
    @Param() params: LicenceIdParamDto,
    @Body() body: DataLicenceOfferDto,
  ): Promise<AdminDataLicence> {
    const input = parse(DataLicenceOfferSchema, body);
    return run(() => this.licences.offer(params.licenceId, input, principal.id));
  }

  @Post('data-licences/:licenceId/decline')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(WRITE)
  @ApiOperation({ summary: 'Decline a request or withdraw an offer, with a note.' })
  @ApiOkResponse({ description: 'The `AdminDataLicence`, `declined`.' })
  @ApiNotFoundResponse({ description: 'No such licence.' })
  @ApiConflictResponse({ description: '`invalid_transition`.' })
  async decline(
    @CurrentUser() principal: Principal,
    @Param() params: LicenceIdParamDto,
    @Body() body: DataLicenceDecisionDto,
  ): Promise<AdminDataLicence> {
    const input = parse(DataLicenceDecisionSchema, body);
    return run(() => this.licences.decline(params.licenceId, input.note, principal.id));
  }

  @Post('data-licences/:licenceId/terminate')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(WRITE)
  @ApiOperation({ summary: 'End an active licence early, with a note.' })
  @ApiOkResponse({ description: 'The `AdminDataLicence`, `terminated`.' })
  @ApiNotFoundResponse({ description: 'No such licence.' })
  @ApiConflictResponse({ description: '`invalid_transition`.' })
  async terminate(
    @CurrentUser() principal: Principal,
    @Param() params: LicenceIdParamDto,
    @Body() body: DataLicenceDecisionDto,
  ): Promise<AdminDataLicence> {
    const input = parse(DataLicenceDecisionSchema, body);
    return run(() => this.licences.terminate(params.licenceId, input.note, principal.id));
  }

  /* ---------------------------------------------------------------- invoices */

  @Get('data-licence-invoices')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Every licence invoice, newest first (TASK-106j).' })
  @ApiOkResponse({ description: 'An `AdminDataLicenceInvoiceList`.' })
  async invoiceList(@Query() query: InvoiceListQueryDto): Promise<AdminDataLicenceInvoiceList> {
    return this.invoices.list({
      licenceId: query.licenceId ?? null,
      businessId: query.businessId ?? null,
      status: query.status ?? null,
      ...page(query),
    });
  }

  @Get('data-licence-invoices/:invoiceId')
  @RequiresPermission(READ)
  @ApiOkResponse({ description: 'An `AdminDataLicenceInvoice`.' })
  @ApiNotFoundResponse({ description: 'No such invoice.' })
  async invoice(@Param() params: InvoiceIdParamDto): Promise<AdminDataLicenceInvoice> {
    return run(() => this.invoices.get(params.invoiceId));
  }

  @Get('data-licences/:licenceId/releases')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'What was delivered under a licence, newest first.' })
  @ApiOkResponse({ description: 'A `DataReleaseList`.' })
  async releaseList(
    @Param() params: LicenceIdParamDto,
    @Query() query: PageQueryDto,
  ): Promise<DataReleaseList> {
    return run(async () => {
      await this.licences.get(params.licenceId);
      return this.releases.list(params.licenceId, page(query));
    });
  }

  @Get('data-licences/:licenceId/downloads')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Every read of a licence’s releases: who, which, how, when.' })
  @ApiOkResponse({ description: 'A `DataReleaseDownloadList`.' })
  async downloads(
    @Param() params: LicenceIdParamDto,
    @Query() query: PageQueryDto,
  ): Promise<DataReleaseDownloadList> {
    return run(async () => {
      await this.licences.get(params.licenceId);
      return this.releases.downloads(params.licenceId, page(query));
    });
  }
}
