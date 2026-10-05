/**
 * `/api/v1/businesses/:businessId/partner-billing` and `…/partner-statements` —
 * how a Certified Partner Program member pays (TASK-106b · `MON-3`; feature map
 * §39 "pay monthly membership"; ADR-163; the dashboard is TASK-106g).
 *
 * **Every route names `permission.billing.manage` at the business** — the
 * people who may commit the business's money (PRD §12 q1100), the API portal's
 * billing routes' permission. No `@Requires()`: paying what is owed, and seeing
 * it, are never gated (a switch turned off must not trap a member in debt).
 * Paying by hand needs an `Idempotency-Key`.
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
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  PartnerStatementPayInputSchema,
  type PartnerBillingAccount,
  type PartnerStatement,
  type PartnerStatementList,
  type PartnerStatementPayment,
} from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  BILLING_PERMISSION,
  PartnerBillingAccountService,
} from './billing/partner-billing-account.service.js';
import { PartnerStatementsService } from './billing/partner-statements.service.js';
import { PARTNERS_DEFAULT_PAGE } from './partners.constants.js';
import {
  BusinessIdParamDto,
  BusinessPageQueryDto,
  BusinessStatementParamDto,
  PartnerStatementPayDto,
} from './partners.dto.js';
import { parse, run } from './partners.http.js';

const SCOPE = { scopeParam: 'businessId' } as const;

@ApiTags('businesses/partner-billing')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId', version: '1' })
export class BusinessPartnerBillingController {
  constructor(
    private readonly accounts: PartnerBillingAccountService,
    private readonly statements: PartnerStatementsService,
  ) {}

  @Get('partner-billing')
  @RequiresPermission(BILLING_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Who pays this business’s partner statements, and what is past due.' })
  @ApiOkResponse({ description: 'A `PartnerBillingAccount`.' })
  async account(@Param() params: BusinessIdParamDto): Promise<PartnerBillingAccount> {
    return this.accounts.view(params.businessId);
  }

  @Put('partner-billing')
  @RequiresPermission(BILLING_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Make the caller the billing member: their default saved card pays every statement.',
  })
  @ApiOkResponse({ description: 'The `PartnerBillingAccount`.' })
  @ApiForbiddenResponse({ description: '`billing_member_not_allowed`.' })
  async becomeBillingMember(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessIdParamDto,
  ): Promise<PartnerBillingAccount> {
    return run(() => this.accounts.setBillingMember(params.businessId, principal.id));
  }

  @Get('partner-statements')
  @RequiresPermission(BILLING_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'This business’s partner statements, newest first, with their lines.' })
  @ApiOkResponse({ description: 'A `PartnerStatementList`.' })
  async list(
    @Param() params: BusinessIdParamDto,
    @Query() query: BusinessPageQueryDto,
  ): Promise<PartnerStatementList> {
    return this.accounts.statementsOf(params.businessId, {
      after: query.after ?? null,
      limit: query.limit ?? PARTNERS_DEFAULT_PAGE,
    });
  }

  @Get('partner-statements/:statementId')
  @RequiresPermission(BILLING_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'One partner statement, with every commission line.' })
  @ApiOkResponse({ description: 'The `PartnerStatement`.' })
  @ApiNotFoundResponse({ description: 'No such statement for this business.' })
  async one(@Param() params: BusinessStatementParamDto): Promise<PartnerStatement> {
    return run(() => this.accounts.statementOf(params.businessId, params.statementId));
  }

  @Post('partner-statements/:statementId/pay')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(BILLING_PERMISSION, SCOPE)
  @RequiresIdempotencyKey()
  @ApiOperation({
    summary: 'Pay a failed statement on-session — the way out of past due.',
    description:
      'Answers the client secret to confirm with Stripe Elements when no saved card is named. ' +
      'The badge and new referrals return when the certification’s last failed statement is paid.',
  })
  @ApiOkResponse({ description: 'A `PartnerStatementPayment`.' })
  @ApiNotFoundResponse({ description: '`not_found`, or `unknown_method`.' })
  @ApiForbiddenResponse({ description: '`payments_frozen`.' })
  @ApiConflictResponse({ description: '`not_payable`: the statement is not `failed`.' })
  @ApiServiceUnavailableResponse({ description: '`not_configured`.' })
  async pay(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessStatementParamDto,
    @Body() body: PartnerStatementPayDto,
  ): Promise<PartnerStatementPayment> {
    const input = parse(PartnerStatementPayInputSchema, body);
    return run(() =>
      this.statements.payByHand(
        params.businessId,
        params.statementId,
        principal.id,
        input.paymentMethodId,
      ),
    );
  }
}
