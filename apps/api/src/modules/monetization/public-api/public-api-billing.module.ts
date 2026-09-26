/**
 * P91b · invoicing the public API (`MON-3`, `MON-1`; ADR-119) — imported by
 * `PublicApiModule` (`api-core`: the portal's billing routes, pay-by-hand) and
 * `PublicApiJobsModule` (`api-worker`: the billing run, usage alerts). A static
 * module, so each root holds one instance.
 *
 * `ApiPaymentListener` is here, and so runs in both processes: they join one
 * consumer group, so each `api.payment.updated` is handled once, by whichever
 * is up — and `settled` is idempotent if it were handled twice.
 */

import { Module } from '@nestjs/common';

import { ApiBillingAccountService } from './billing/api-billing-account.service.js';
import { ApiBillingAnnouncer } from './billing/api-billing.announcer.js';
import { ApiInvoiceService } from './billing/api-invoice.service.js';
import { ApiPaymentListener } from './billing/api-payment.listener.js';
import { PublicApiDataModule } from './public-api-data.module.js';

@Module({
  imports: [PublicApiDataModule],
  providers: [ApiBillingAnnouncer, ApiInvoiceService, ApiBillingAccountService, ApiPaymentListener],
  exports: [ApiBillingAnnouncer, ApiInvoiceService, ApiBillingAccountService],
})
export class PublicApiBillingModule {}
