/**
 * Feature map §28's "invoices (PDF)" — the `invoice` queue's worker.
 *
 * ## JEIGER archives Stripe's document; it does not render its own
 *
 * An invoice is a legal document whose layout, numbering, tax wording and
 * retention are decided by the jurisdiction it is issued in — not by this
 * repository, and not by a template somebody wrote once. Stripe already
 * produces one, numbers it (`invoices.number`) and keeps it compliant per
 * market, and it is the document the customer's card statement reconciles
 * against. Rendering a *second* document with JEIGER's own layout would create
 * two records of one transaction that could disagree, which is the one property
 * an invoice must not have.
 *
 * So this job fetches the hosted PDF and stores it in the **private** bucket,
 * and the finance console serves it through a signed URL. What that buys over
 * simply linking to Stripe is the thing an archive is for: the document
 * survives the Stripe account, the URL cannot expire out from under an
 * auditor, and `billing.invoice_pdf_retention_days` — seven years by default,
 * the common statutory floor — is JEIGER's to honour rather than a vendor's.
 *
 * Recorded as a PRD §12 open question, because "render our own invoice" is a
 * reasonable other answer for a platform that later bills outside Stripe.
 *
 * ## `0` disables archiving
 *
 * `billing.invoice_pdf_retention_days = 0` means "leave the document at
 * Stripe", and the job returns immediately. A deployment that has not decided
 * where tax records live should not be quietly accumulating them in an object
 * store.
 */

import { Processor } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { StorageService } from '../../../infra/storage/storage.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import { InvoiceStore } from './invoice.store.js';

/** The job a paid invoice schedules. */
export interface InvoiceArchiveJob {
  readonly invoiceId: string;
}

export const INVOICE_ARCHIVE_JOB = 'invoice.archive';

/**
 * Where an archived invoice lives in the private bucket.
 *
 * Keyed by the JEIGER invoice id rather than the Stripe one, so the key is
 * stable if the platform ever bills through something else, and prefixed by
 * year so a retention sweep is a prefix delete rather than a scan.
 */
export function invoiceObjectKey(invoiceId: string, createdAt: Date): string {
  return `invoices/${createdAt.getUTCFullYear()}/${invoiceId}.pdf`;
}

@Injectable()
@Processor('invoice')
export class InvoicePdfProcessor extends JeigerWorkerHost<InvoiceArchiveJob> {
  protected readonly queue = 'invoice' as const;

  constructor(
    queues: QueueService,
    private readonly invoices: InvoiceStore,
    private readonly storage: StorageService,
    private readonly config: ConfigStore,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
  ) {
    super(queues);
  }

  protected async handle(job: Job<InvoiceArchiveJob>): Promise<void> {
    const row = await this.invoices.findById(job.data.invoiceId);
    if (row === null) return;
    // Already archived. The job id makes a redelivery a no-op, and this makes a
    // *re-enqueue* one too.
    if (row.pdfObjectKey !== null) return;

    const retentionDays = await this.config.get('billing.invoice_pdf_retention_days');
    if (retentionDays === 0) {
      this.logger.debug('invoice archiving is disabled (billing.invoice_pdf_retention_days = 0)');
      return;
    }

    if (!this.stripe.isConfigured()) return;

    const invoice = await this.stripe.fetchInvoice(row.stripeInvoiceId);
    if (invoice.pdfUrl === null) {
      // A draft or a voided invoice has no PDF. Not an error and not worth a
      // retry: the job is enqueued on `invoice.paid`, so this means the invoice
      // moved on before the worker reached it.
      this.logger.debug(`invoice ${row.stripeInvoiceId} has no hosted PDF; nothing to archive`);
      return;
    }

    const pdf = await this.stripe.fetchInvoicePdf(invoice.pdfUrl);
    const key = invoiceObjectKey(row.id, row.createdAt);

    await this.storage.putObject('private', key, pdf, 'application/pdf');
    await this.invoices.setPdfObjectKey(row.id, key);

    this.logger.log(`archived invoice ${row.stripeInvoiceId} to ${key}`);
  }
}
