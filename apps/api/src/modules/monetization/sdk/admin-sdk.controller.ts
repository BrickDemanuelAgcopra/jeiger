/**
 * `/api/v1/admin/sdk/licences` — the SDK licence manager (TASK-107c · `MON-4`;
 * feature map §39 "SDK license manager, keys, usage metering"; the console is
 * TASK-107e, beside API Plans & Metering).
 *
 * Permissions (PRD §12 q1188): reading is `permission.api.read` and writing
 * `permission.api.manage`, the API Plans pair. Every write is audited in its
 * own transaction. No `@Requires()`: these are internal routes (the
 * `/admin/flags` reasoning). Pricing and the rev-share statement are
 * TASK-107d's.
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
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  SdkLicenceInputSchema,
  SdkLicenceTransitionSchema,
  SdkLicenceUpdateSchema,
  SdkUsageQuerySchema,
  type SdkKeyList,
  type SdkLicence,
  type SdkLicenceList,
  type SdkUsageReport,
} from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { SdkKeysService } from './sdk-keys.service.js';
import { SdkLicencesService } from './sdk-licences.service.js';
import { SdkUsageService } from './sdk-usage.service.js';
import { SDK_ADMIN_READ, SDK_ADMIN_WRITE, SDK_DEFAULT_PAGE } from './sdk.constants.js';
import {
  CreateSdkLicenceDto,
  LicenceIdParamDto,
  LicenceKeyParamDto,
  SdkLicenceListQueryDto,
  SdkLicenceTermsDto,
  SdkLicenceTransitionDto,
  SdkUsageQueryDto,
} from './sdk.dto.js';
import { parse, run } from './sdk.http.js';

const WHAT = 'an SDK licence';

@ApiTags('admin/sdk')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/sdk/licences', version: '1' })
export class AdminSdkController {
  constructor(
    private readonly licences: SdkLicencesService,
    private readonly keys: SdkKeysService,
    private readonly usage: SdkUsageService,
  ) {}

  @Get()
  @RequiresPermission(SDK_ADMIN_READ)
  @ApiOperation({ summary: 'Every SDK licence, newest first.' })
  @ApiOkResponse({ description: 'An `SdkLicenceList`.' })
  async list(@Query() query: SdkLicenceListQueryDto): Promise<SdkLicenceList> {
    return this.licences.list({
      state: query.state ?? null,
      partnerId: query.partnerId ?? null,
      after: query.after ?? null,
      limit: query.limit ?? SDK_DEFAULT_PAGE,
    });
  }

  @Post()
  @RequiresPermission(SDK_ADMIN_WRITE)
  @ApiOperation({
    summary: 'Issue a licence (`draft`) to a licensee partner.',
    description: 'A live `integration` partner that is a business (PRD §12 q1187).',
  })
  @ApiCreatedResponse({ description: 'The `SdkLicence`.' })
  @ApiBadRequestResponse({ description: 'Not a licence (`fieldErrors`).' })
  @ApiForbiddenResponse({ description: 'SDK licensing is switched off (`reason: flag`).' })
  @ApiConflictResponse({ description: '`not_licensee`.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CreateSdkLicenceDto,
  ): Promise<SdkLicence> {
    const input = parse(SdkLicenceInputSchema, body, WHAT);
    return run(() => this.licences.create(input, principal.id));
  }

  @Get(':licenceId')
  @RequiresPermission(SDK_ADMIN_READ)
  @ApiOperation({ summary: 'One licence.' })
  @ApiOkResponse({ description: 'The `SdkLicence`.' })
  @ApiNotFoundResponse({ description: 'No such licence.' })
  async get(@Param() params: LicenceIdParamDto): Promise<SdkLicence> {
    return run(() => this.licences.get(params.licenceId));
  }

  @Put(':licenceId')
  @RequiresPermission(SDK_ADMIN_WRITE)
  @ApiOperation({
    summary: 'Replace a licence’s terms: name, engines, rate limit and term.',
    description: 'Takes effect on the next engine call. An ended licence never changes.',
  })
  @ApiOkResponse({ description: 'The `SdkLicence`.' })
  @ApiBadRequestResponse({ description: 'Not a licence (`fieldErrors`).' })
  @ApiNotFoundResponse({ description: 'No such licence.' })
  @ApiConflictResponse({ description: '`licence_ended`.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: LicenceIdParamDto,
    @Body() body: SdkLicenceTermsDto,
  ): Promise<SdkLicence> {
    const input = parse(SdkLicenceUpdateSchema, body, WHAT);
    return run(() => this.licences.update(params.licenceId, input, principal.id));
  }

  @Post(':licenceId/status')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(SDK_ADMIN_WRITE)
  @ApiOperation({
    summary: 'Activate, suspend, reinstate or end a licence.',
    description:
      '`draft → active ⇄ suspended`, and `ended` from any of them for good. Suspending and ending need a reason; opening needs the licensee partner active. Takes effect on the next engine call.',
  })
  @ApiOkResponse({ description: 'The `SdkLicence`.' })
  @ApiBadRequestResponse({ description: '`reason_required`.' })
  @ApiNotFoundResponse({ description: 'No such licence.' })
  @ApiConflictResponse({ description: '`invalid_transition` or `licensee_not_active`.' })
  async transition(
    @CurrentUser() principal: Principal,
    @Param() params: LicenceIdParamDto,
    @Body() body: SdkLicenceTransitionDto,
  ): Promise<SdkLicence> {
    const input = parse(
      SdkLicenceTransitionSchema,
      { action: body.action, reason: body.reason ?? null },
      'a licence move',
    );
    return run(() => this.licences.transition(params.licenceId, input, principal.id));
  }

  @Get(':licenceId/keys')
  @RequiresPermission(SDK_ADMIN_READ)
  @ApiOperation({ summary: 'A licence’s keys, live and revoked. Never a secret.' })
  @ApiOkResponse({ description: 'An `SdkKeyList`.' })
  @ApiNotFoundResponse({ description: 'No such licence.' })
  async keysOf(@Param() params: LicenceIdParamDto): Promise<SdkKeyList> {
    return run(async () => {
      await this.licences.row(params.licenceId);
      return { items: await this.keys.list(params.licenceId) };
    });
  }

  @Post(':licenceId/keys/:keyId/revoke')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(SDK_ADMIN_WRITE)
  @ApiOperation({ summary: 'Revoke a licensee’s key — the abuse control. Audited.' })
  @ApiNoContentResponse({ description: 'Revoked; the next call with it is a 401.' })
  @ApiNotFoundResponse({ description: 'No such key on this licence.' })
  @ApiConflictResponse({ description: '`already_revoked`.' })
  async revokeKey(
    @CurrentUser() principal: Principal,
    @Param() params: LicenceKeyParamDto,
  ): Promise<void> {
    await run(() => this.keys.revoke(params.licenceId, params.keyId, principal.id, true));
  }

  @Get(':licenceId/usage')
  @RequiresPermission(SDK_ADMIN_READ)
  @ApiOperation({
    summary: 'A month of a licence’s metered engine calls: each day, and each engine’s month.',
  })
  @ApiOkResponse({ description: 'An `SdkUsageReport`.' })
  @ApiNotFoundResponse({ description: 'No such licence.' })
  async usageOf(
    @Param() params: LicenceIdParamDto,
    @Query() query: SdkUsageQueryDto,
  ): Promise<SdkUsageReport> {
    const { month } = parse(SdkUsageQuerySchema, query, 'a month');
    return run(async () => {
      await this.licences.row(params.licenceId);
      return this.usage.report(params.licenceId, month);
    });
  }
}
