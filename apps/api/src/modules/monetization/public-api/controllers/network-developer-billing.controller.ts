/**
 * `/networks/:networkId/developer/{billing,invoices}` — who pays for a Pro
 * Network's API use, its invoices, and paying a failed one by hand (P100h ·
 * `NET-1`, `MON-3`; PRD §12 q922; ADR-138). `DeveloperBillingController`'s
 * twin.
 *
 * A business splits reading the standing (`permission.developer.manage`) from
 * deciding who pays (`permission.billing.manage`); a network has neither, so
 * every route asks `permission.network.manage` at the network, and the billing
 * member is whichever Network Admin chooses to pay (`ApiBillingAccountService`
 * asks again). None carries `@Requires()`: paying what is owed is never gated
 * on a plan, and a founder whose plan lapsed must still let the network settle
 * its last month.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { ApiBillingAccount, ApiInvoice, ApiInvoicePayment } from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../../../infra/idempotency/idempotency.decorator.js';
import { RequiresPermission } from '../../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../../identity/current-user.decorator.js';
import type { Principal } from '../../../identity/identity.types.js';
import { ApiBillingAccountService } from '../billing/api-billing-account.service.js';
import { ApiInvoiceService } from '../billing/api-invoice.service.js';
import { NETWORK_DEVELOPER_PERMISSION } from '../public-api.constants.js';
import {
  ApiBillingAccountResponse,
  ApiInvoiceListResponse,
  ApiInvoicePaymentResponse,
  ApiPayInvoiceBodyDto,
  NetworkApiInvoiceParamDto,
} from '../public-api.dto.js';
import { translatePublicApiError } from '../public-api.errors.js';
import { networkOwner } from '../public-api.owner.js';

const SCOPE = { scopeParam: 'networkId' } as const;

@ApiTags('developer')
@ApiBearerAuth()
@Controller({ path: 'networks/:networkId/developer', version: '1' })
export class NetworkDeveloperBillingController {
  constructor(
    private readonly accounts: ApiBillingAccountService,
    private readonly invoices: ApiInvoiceService,
  ) {}

  @Get('billing')
  @RequiresPermission(NETWORK_DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Who pays for this network’s API use, and which applications are past due.',
  })
  @ApiOkResponse({ type: ApiBillingAccountResponse })
  async billing(@Param('networkId', ParseUUIDPipe) networkId: string): Promise<ApiBillingAccount> {
    return this.accounts.view(networkOwner(networkId));
  }

  @Put('billing')
  @RequiresPermission(NETWORK_DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Pay for this network’s API use with your saved card.',
    description: 'Makes the calling Network Admin the billing member (PRD §12 q922).',
  })
  @ApiOkResponse({ type: ApiBillingAccountResponse })
  @ApiForbiddenResponse({ description: '`billing_member_not_allowed`.' })
  async becomeBillingMember(
    @Param('networkId', ParseUUIDPipe) networkId: string,
    @CurrentUser() principal: Principal,
  ): Promise<ApiBillingAccount> {
    return translatePublicApiError(async () =>
      this.accounts.setBillingMember(networkOwner(networkId), principal.id),
    );
  }

  @Get('invoices')
  @RequiresPermission(NETWORK_DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The network’s API invoices, newest month first.' })
  @ApiOkResponse({ type: ApiInvoiceListResponse })
  async listInvoices(
    @Param('networkId', ParseUUIDPipe) networkId: string,
  ): Promise<{ items: ApiInvoice[] }> {
    return { items: await this.accounts.invoices(networkOwner(networkId)) };
  }

  @Post('invoices/:invoiceId/pay')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(NETWORK_DEVELOPER_PERMISSION, SCOPE)
  @RequiresIdempotencyKey()
  @ApiOperation({
    summary: 'Pay a network’s failed invoice on-session — the way out of past due.',
    description:
      'Answers the client secret to confirm with Stripe Elements when no saved card is named. ' +
      'The application’s calls resume when its last failed invoice is paid.',
  })
  @ApiOkResponse({ type: ApiInvoicePaymentResponse })
  @ApiNotFoundResponse({ description: '`not_found`, or `unknown_method`.' })
  @ApiConflictResponse({ description: '`not_payable`: the invoice is not `failed`.' })
  async payInvoice(
    @Param() params: NetworkApiInvoiceParamDto,
    @CurrentUser() principal: Principal,
    @Body() body: ApiPayInvoiceBodyDto,
  ): Promise<ApiInvoicePayment> {
    return translatePublicApiError(async () =>
      this.invoices.payByHand(
        networkOwner(params.networkId),
        params.invoiceId,
        principal.id,
        body.paymentMethodId,
      ),
    );
  }
}
