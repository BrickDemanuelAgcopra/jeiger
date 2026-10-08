/**
 * `/api/v1/businesses/:businessId/sdk/licences` — the licensee's half
 * (TASK-107c · `MON-4`; feature map §39 "Partner console": "keys, usage
 * metering"; the dashboard is TASK-107f).
 *
 * A business holds a licence when its live partner is the licence's licensee
 * (ADR-172 §1). Every route but the list goes through
 * `SdkLicencesService.heldBy`, so another business's licence is the same 404
 * as a licence that does not exist.
 *
 * Permission: `permission.developer.manage` at the business — the developer
 * portal's, since a licence key is a developer credential (q1189). No
 * `@Requires()`: §29's matrix sells no tier of SDK licensing (q543's shape),
 * so the `sdk_licensing` flag is asked in the service when a key is minted.
 * Listing, revoking and reading usage are never gated.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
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
  SdkKeyInputSchema,
  SdkUsageQuerySchema,
  type SdkKeyCreated,
  type SdkKeyList,
  type SdkLicence,
  type SdkLicenceList,
  type SdkUsageReport,
} from '@jeiger/contracts';

import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { SdkKeysService } from './sdk-keys.service.js';
import { SdkLicencesService, toSdkLicence } from './sdk-licences.service.js';
import { SdkUsageService } from './sdk-usage.service.js';
import { SDK_DEFAULT_PAGE, SDK_LICENSEE_PERMISSION } from './sdk.constants.js';
import {
  BusinessIdParamDto,
  BusinessLicenceKeyParamDto,
  BusinessLicenceParamDto,
  MintSdkKeyDto,
  SdkPageQueryDto,
  SdkUsageQueryDto,
} from './sdk.dto.js';
import { parse, run } from './sdk.http.js';

const SCOPE = { scopeParam: 'businessId' } as const;

@ApiTags('businesses/sdk')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/sdk/licences', version: '1' })
export class BusinessSdkController {
  constructor(
    private readonly licences: SdkLicencesService,
    private readonly keys: SdkKeysService,
    private readonly usage: SdkUsageService,
  ) {}

  @Get()
  @RequiresPermission(SDK_LICENSEE_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The SDK licences this business holds, newest first.' })
  @ApiOkResponse({ description: 'An `SdkLicenceList`; empty when the business is no licensee.' })
  async list(
    @Param() params: BusinessIdParamDto,
    @Query() query: SdkPageQueryDto,
  ): Promise<SdkLicenceList> {
    return this.licences.heldList(params.businessId, {
      after: query.after ?? null,
      limit: query.limit ?? SDK_DEFAULT_PAGE,
    });
  }

  @Get(':licenceId')
  @RequiresPermission(SDK_LICENSEE_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'One licence this business holds.' })
  @ApiOkResponse({ description: 'The `SdkLicence`.' })
  @ApiNotFoundResponse({ description: 'No such licence held here.' })
  async get(@Param() params: BusinessLicenceParamDto): Promise<SdkLicence> {
    return run(async () =>
      toSdkLicence(await this.licences.heldBy(params.businessId, params.licenceId), new Date()),
    );
  }

  @Get(':licenceId/keys')
  @RequiresPermission(SDK_LICENSEE_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The licence’s keys, live and revoked. Never a secret.' })
  @ApiOkResponse({ description: 'An `SdkKeyList`.' })
  @ApiNotFoundResponse({ description: 'No such licence held here.' })
  async keysOf(@Param() params: BusinessLicenceParamDto): Promise<SdkKeyList> {
    return run(async () => {
      await this.licences.heldBy(params.businessId, params.licenceId);
      return { items: await this.keys.list(params.licenceId) };
    });
  }

  @Post(':licenceId/keys')
  @RequiresPermission(SDK_LICENSEE_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Mint a key. The secret is in this answer and nowhere else, ever.',
    description:
      'A `jsk_` key for the engine routes, usable from the listed address ranges (all, when empty) while the licence is in force. At most `sdk.keys_max_per_licence` live keys.',
  })
  @ApiCreatedResponse({ description: 'An `SdkKeyCreated`: the key and its secret.' })
  @ApiBadRequestResponse({ description: 'Not a key (`fieldErrors`).' })
  @ApiForbiddenResponse({ description: 'SDK licensing is switched off (`reason: flag`).' })
  @ApiNotFoundResponse({ description: 'No such licence held here.' })
  @ApiConflictResponse({ description: '`licence_ended` or `too_many_keys`.' })
  async mint(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessLicenceParamDto,
    @Body() body: MintSdkKeyDto,
  ): Promise<SdkKeyCreated> {
    const input = parse(SdkKeyInputSchema, body, 'an SDK key');
    return run(async () => {
      await this.licences.heldBy(params.businessId, params.licenceId);
      return this.keys.mint(params.licenceId, input, principal.id);
    });
  }

  @Delete(':licenceId/keys/:keyId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(SDK_LICENSEE_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Revoke a key. Never gated; the next call with it is a 401.' })
  @ApiNoContentResponse({ description: 'Revoked.' })
  @ApiNotFoundResponse({ description: 'No such key on a licence held here.' })
  @ApiConflictResponse({ description: '`already_revoked`.' })
  async revoke(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessLicenceKeyParamDto,
  ): Promise<void> {
    await run(async () => {
      await this.licences.heldBy(params.businessId, params.licenceId);
      await this.keys.revoke(params.licenceId, params.keyId, principal.id, false);
    });
  }

  @Get(':licenceId/usage')
  @RequiresPermission(SDK_LICENSEE_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'A month of the licence’s metered engine calls: each day, and each engine’s month.',
    description: 'Only served calls are counted; the month-to-date is at most an hour old.',
  })
  @ApiOkResponse({ description: 'An `SdkUsageReport`.' })
  @ApiNotFoundResponse({ description: 'No such licence held here.' })
  async usageOf(
    @Param() params: BusinessLicenceParamDto,
    @Query() query: SdkUsageQueryDto,
  ): Promise<SdkUsageReport> {
    const { month } = parse(SdkUsageQuerySchema, query, 'a month');
    return run(async () => {
      await this.licences.heldBy(params.businessId, params.licenceId);
      return this.usage.report(params.licenceId, month);
    });
  }
}
