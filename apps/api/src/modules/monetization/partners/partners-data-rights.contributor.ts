/**
 * What the Certified Partner Program erases and exports for one person
 * (`AUTH-6`; TASK-106a).
 *
 * Every row here is a **business's**: its applications, its referred jobs and
 * what they owe. A person appears only as the member of staff who applied
 * (`certifications.applied_by`) or reported a value (`referral_jobs.reported_by`).
 * Erasure **detaches** them — the business's standing and its commission
 * stay, because they are the business's obligations, not the person's — and
 * the export lists what they did. Audits and commission entries name nobody.
 *
 * TASK-106b: a person is also a business's **billing member**
 * (`partner_billing_accounts`) and the payer a statement was raised for
 * (`partner_statements.billing_user_id`). Both are detached: the statements
 * and what they owe are the business's, and a business left with no billing
 * member has its next statement fail as `no_billing_member`, as it would had
 * nobody been chosen. The ledger keeps its own payer (commerce's contributor).
 *
 * Idempotent: a redelivered erasure detaches nothing and reports zero.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { PartnerBillingStore } from './billing/partner-billing.store.js';
import { PartnersStore } from './partners.store.js';

@Injectable()
export class PartnersDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: PartnersStore,
    private readonly billing: PartnerBillingStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'certified_partners',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const detached = await this.store.detachAccount(userId);
    const billing = await this.billing.detachAccount(userId);
    return {
      removed: {},
      retained: {
        'certifications.applied_by': detached.certifications,
        'referral_jobs.reported_by': detached.jobs,
        'partner_billing_accounts.billing_user_id': billing.accounts,
        'partner_statements.billing_user_id': billing.statements,
      },
    };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const [acted, paid] = await Promise.all([
      this.store.actedBy(userId),
      this.billing.paidBy(userId),
    ]);
    return {
      billingMemberOf: paid.accounts.map((row) => ({ businessId: row.businessId })),
      statementsBilledTo: paid.statements.map((row) => ({
        statementId: row.id,
        month: row.month,
      })),
      applications: acted.applications.map((row) => ({
        certificationId: row.id,
        appliedAt: row.appliedAt.toISOString(),
      })),
      valueReports: acted.reports.map((row) => ({
        referralJobId: row.id,
        reportedAt: row.reportedAt?.toISOString() ?? null,
      })),
    };
  }
}
