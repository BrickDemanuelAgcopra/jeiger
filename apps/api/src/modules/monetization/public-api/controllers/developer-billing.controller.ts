/**
 * `/businesses/:businessId/developer/{billing,invoices}` — who pays for the
 * business's API use, its invoices, and paying a failed one by hand (P91b ·
 * `MON-3`, `MON-1`; feature map §39 "Developer portal: … usage & billing").
 * Its screen is the Developer section's Billing tab in `apps/business` (P93c).
 *
 * The ads module's split (P79), for its reason — two permissions answer two
 * questions about one account:
 *
 * - **`permission.developer.manage`** reads the billing standing, because a
 *   developer whose calls answer 402 must be able to see why;
 * - **`permission.billing.manage`** decides who pays, reads the invoices and pays
 *   one by hand.
 *
 * None carries `@Requires()`: paying what is owed is never gated on a plan (the
 * requires sweep passes a route that names its permission), and a lapsed
 * `api.access` must still let a business settle its last month.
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
import {
  ApiBillingAccountService,
  BILLING_PERMISSION,
} from '../billing/api-billing-account.service.js';
import { ApiInvoiceService } from '../billing/api-invoice.service.js';
import { DEVELOPER_PERMISSION } from '../public-api.constants.js';
import {
  ApiBillingAccountResponse,
  ApiInvoiceListResponse,
  ApiInvoiceParamDto,
  ApiInvoicePaymentResponse,
  ApiPayInvoiceBodyDto,
} from '../public-api.dto.js';
import { translatePublicApiError } from '../public-api.errors.js';
import { businessOwner } from '../public-api.owner.js';

const SCOPE = { scopeParam: 'businessId' } as const;

@ApiTags('developer')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/developer', version: '1' })
export class DeveloperBillingController {
  constructor(
    private readonly accounts: ApiBillingAccountService,
    private readonly invoices: ApiInvoiceService,
  ) {}

  @Get('billing')
  @RequiresPermission(DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Who pays for this business’s API use, and which applications are past due.',
  })
  @ApiOkResponse({ type: ApiBillingAccountResponse })
  async billing(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<ApiBillingAccount> {
    return this.accounts.view(businessOwner(businessId));
  }

  @Put('billing')
  @RequiresPermission(BILLING_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Pay for this business’s API use with your saved card.',
    description:
      'Makes the caller the billing member every later invoice is charged to (PRD §12 q760).',
  })
  @ApiOkResponse({ type: ApiBillingAccountResponse })
  @ApiForbiddenResponse({ description: '`billing_member_not_allowed`.' })
  async becomeBillingMember(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
  ): Promise<ApiBillingAccount> {
    return translatePublicApiError(async () =>
      this.accounts.setBillingMember(businessOwner(businessId), principal.id),
    );
  }

  @Get('invoices')
  @RequiresPermission(BILLING_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'API invoices, newest month first.' })
  @ApiOkResponse({ type: ApiInvoiceListResponse })
  async listInvoices(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<{ items: ApiInvoice[] }> {
    return { items: await this.accounts.invoices(businessOwner(businessId)) };
  }

  @Post('invoices/:invoiceId/pay')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(BILLING_PERMISSION, SCOPE)
  @RequiresIdempotencyKey()
  @ApiOperation({
    summary: 'Pay a failed invoice on-session — the way out of past due.',
    description:
      'Answers the client secret to confirm with Stripe Elements when no saved card is named. ' +
      'The application’s calls resume when its last failed invoice is paid.',
  })
  @ApiOkResponse({ type: ApiInvoicePaymentResponse })
  @ApiNotFoundResponse({ description: '`not_found`, or `unknown_method`.' })
  @ApiConflictResponse({ description: '`not_payable`: the invoice is not `failed`.' })
  async payInvoice(
    @Param() params: ApiInvoiceParamDto,
    @CurrentUser() principal: Principal,
    @Body() body: ApiPayInvoiceBodyDto,
  ): Promise<ApiInvoicePayment> {
    return translatePublicApiError(async () =>
      this.invoices.payByHand(
        businessOwner(params.businessId),
        params.invoiceId,
        principal.id,
        body.paymentMethodId,
      ),
    );
  }
}
