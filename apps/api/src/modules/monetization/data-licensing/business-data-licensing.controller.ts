/**
 * `/api/v1/businesses/:businessId/datasets` and `…/data-licences` — a business
 * licensing anonymised data (TASK-106d · `MON-3`; feature map §39 "Data
 * licensing": Enterprises "Request dataset / license"; the dashboard is
 * TASK-106r).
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
 *
 * **Invoices** (TASK-106j, ADR-168) are money, so reading them, paying a
 * failed one by hand (with an `Idempotency-Key`) and taking over as a
 * licence's payer all name `permission.billing.manage` — the partner
 * statements' rule. None is gated: paying what is owed is never switched off.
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
  Put,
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
  DataLicenceInvoicePaySchema,
  DataLicenceRequestSchema,
  dataReleaseCsv,
  type DataLicence,
  type DataLicenceInvoice,
  type DataLicenceInvoiceList,
  type DataLicenceInvoicePayment,
  type DataLicenceList,
  type DataRelease,
  type DataReleaseContent,
  type DataReleaseList,
  type Dataset,
  type DatasetList,
} from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { DataLicenceInvoicesService } from './billing/data-licence-invoices.service.js';
import { DataLicencesService } from './data-licences.service.js';
import { DATA_LICENSING_DEFAULT_PAGE } from './data-licensing.constants.js';
import {
  BusinessDatasetParamDto,
  BusinessIdParamDto,
  BusinessInvoiceParamDto,
  BusinessLicenceParamDto,
  BusinessReleaseParamDto,
  DataLicenceInvoicePayDto,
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
    private readonly invoices: DataLicenceInvoicesService,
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
  @ApiConflictResponse({
    description:
      '`invalid_transition`, `not_published`, or `no_payment_method` (a priced licence needs a saved card).',
  })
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
  @ApiConflictResponse({
    description:
      '`not_in_force`, `too_large`, `past_due` (an invoice failed) or `payment_pending` (this period’s charge is in flight).',
  })
  @ApiServiceUnavailableResponse({ description: '`not_configured` or `source_unavailable`.' })
  async deliver(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessLicenceParamDto,
  ): Promise<DataRelease> {
    return run(() => this.releases.deliver(params.businessId, params.licenceId, principal.id));
  }

  /* ---------------------------------------------------------------- invoices */

  @Get('data-licences/:licenceId/invoices')
  @RequiresPermission(BILLING, SCOPE)
  @ApiOperation({ summary: 'What this licence has been invoiced, newest first.' })
  @ApiOkResponse({ description: 'A `DataLicenceInvoiceList`.' })
  @ApiNotFoundResponse({ description: 'No such licence for this business.' })
  async invoiceList(
    @Param() params: BusinessLicenceParamDto,
    @Query() query: PageQueryDto,
  ): Promise<DataLicenceInvoiceList> {
    return run(() =>
      this.invoices.listForLicence(params.businessId, params.licenceId, page(query)),
    );
  }

  @Get('data-licences/:licenceId/invoices/:invoiceId')
  @RequiresPermission(BILLING, SCOPE)
  @ApiOkResponse({ description: 'A `DataLicenceInvoice`.' })
  @ApiNotFoundResponse({ description: 'No such invoice for this licence.' })
  async invoice(@Param() params: BusinessInvoiceParamDto): Promise<DataLicenceInvoice> {
    return run(() =>
      this.invoices.getForBusiness(params.businessId, params.licenceId, params.invoiceId),
    );
  }

  @Post('data-licences/:licenceId/invoices/:invoiceId/pay')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(BILLING, SCOPE)
  @RequiresIdempotencyKey()
  @ApiOperation({
    summary: 'Pay a failed invoice on-session — the way out of past due.',
    description:
      'Answers the client secret to confirm with Stripe Elements when no saved card is named. ' +
      'Delivery resumes when the licence’s last failed invoice is paid.',
  })
  @ApiOkResponse({ description: 'A `DataLicenceInvoicePayment`.' })
  @ApiNotFoundResponse({ description: 'No such invoice for this licence.' })
  @ApiConflictResponse({
    description: '`not_payable`, `payments_frozen` or `unknown_method`.',
  })
  @ApiServiceUnavailableResponse({ description: '`payments_unavailable`.' })
  async pay(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessInvoiceParamDto,
    @Body() body: DataLicenceInvoicePayDto,
  ): Promise<DataLicenceInvoicePayment> {
    const input = parse(DataLicenceInvoicePaySchema, body);
    return run(() =>
      this.invoices.payByHand(
        params.businessId,
        params.licenceId,
        params.invoiceId,
        principal.id,
        input.paymentMethodId,
      ),
    );
  }

  @Put('data-licences/:licenceId/payer')
  @RequiresPermission(BILLING, SCOPE)
  @ApiOperation({
    summary: 'Make the caller the payer of this licence’s next invoices.',
    description: 'The caller needs a saved card; invoices already raised keep their payer.',
  })
  @ApiOkResponse({ description: 'The `DataLicence`.' })
  @ApiNotFoundResponse({ description: 'No such licence for this business.' })
  @ApiConflictResponse({ description: '`no_payment_method` or `invalid_transition`.' })
  async takeOverPayer(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessLicenceParamDto,
  ): Promise<DataLicence> {
    return run(async () => {
      await this.invoices.takeOverPayer(params.businessId, params.licenceId, principal.id);
      return this.licences.getForBusiness(params.businessId, params.licenceId);
    });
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
