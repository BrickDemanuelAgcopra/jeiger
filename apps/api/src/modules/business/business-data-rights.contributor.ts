/**
 * What the `business` module erases and exports for one person (`AUTH-6`).
 *
 * ## Erasure unclaims a listing; it does not delete it
 *
 * The decision recorded in ADR-026, and the one thing about this file worth
 * arguing with. A business listing is a **directory entry about a business**,
 * not personal data about the person who happened to claim it: other people
 * have reviewed it, saved it, booked it and — from P44 — hold event bookings
 * against it. Deleting it on one individual's erasure request would remove a
 * public record on the strength of a relationship that erasure is ending
 * anyway. So `owner_user_id` and `claimed_at` are nulled and the listing
 * returns to unclaimed, which is exactly the state it was in before that person
 * arrived.
 *
 * The database says the same thing on its own: `businesses_owner_fkey` is `ON
 * DELETE SET NULL`, so the row survives even if this contributor never ran.
 * That redundancy is deliberate — `ErasureService` deletes PostgreSQL last, and
 * a listing that vanished because a foreign key cascaded would be the one
 * outcome nobody could undo.
 *
 * **What *is* deleted is the personal half**: the contact addresses, evidence,
 * statements and allegations the person typed into their own submissions,
 * reports and verification requests. Those are theirs.
 *
 * ## The receipt names the unclaimed listings
 *
 * `ErasureOutcome.removed` counts rows removed; `unclaimed` is reported beside
 * it, because "your listings were released, not deleted" is precisely the thing
 * a subject-access response has to be able to say.
 *
 * ## Registration, not import
 *
 * `DataRightsRegistry` is `@Global()` and this provider is injected by nothing:
 * it registers itself in `onModuleInit`. The consequence CLAUDE.md records is
 * why `BusinessModule` is in `api-worker.module.ts` — "a module absent from
 * `api-worker.module.ts` is a module whose rows survive an erasure, silently".
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { BusinessRow } from './entities/business.entity.js';
import { BusinessReportRow } from './entities/business-report.entity.js';
import { BusinessSubmissionRow } from './entities/business-submission.entity.js';
import { VerificationRow } from './entities/verification.entity.js';

/** What a subject-access response says about this module. */
export interface BusinessExportSection {
  readonly ownedBusinesses: {
    id: string;
    name: string;
    slug: string;
    status: string;
    claimedAt: string | null;
  }[];
  readonly submissions: {
    id: string;
    kind: string;
    status: string;
    contactEmail: string | null;
    createdAt: string;
  }[];
  readonly reports: { id: string; businessId: string; kind: string; createdAt: string }[];
  readonly verifications: { id: string; kind: string; status: string; createdAt: string }[];
}

@Injectable()
export class BusinessDataRightsContributor implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly registry: DataRightsRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'business',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const businesses = this.dataSource.getRepository(BusinessRow);
    const submissions = this.dataSource.getRepository(BusinessSubmissionRow);
    const reports = this.dataSource.getRepository(BusinessReportRow);
    const verifications = this.dataSource.getRepository(VerificationRow);

    // The personal half goes first, for the reason `ErasureService` deletes
    // `users` last: a failure halfway must leave rows that are still findable.
    const removedSubmissions = await submissions.delete({ submittedBy: userId });
    const removedReports = await reports.delete({ reporterUserId: userId });
    const removedVerifications = await verifications.delete({ submittedBy: userId });

    const unclaimed = await businesses.update(
      { ownerUserId: userId },
      { ownerUserId: null, claimedAt: null },
    );

    return {
      removed: {
        business_submissions: removedSubmissions.affected ?? 0,
        business_reports: removedReports.affected ?? 0,
        verifications: removedVerifications.affected ?? 0,
      },
      // Not a deletion, and reported as what it is.
      retained: { businesses_unclaimed: unclaimed.affected ?? 0 },
    };
  }

  private async exportFor(userId: string): Promise<BusinessExportSection> {
    const [owned, submissions, reports, verifications] = await Promise.all([
      this.dataSource.getRepository(BusinessRow).find({ where: { ownerUserId: userId } }),
      this.dataSource
        .getRepository(BusinessSubmissionRow)
        .find({ where: { submittedBy: userId }, order: { createdAt: 'ASC' } }),
      this.dataSource
        .getRepository(BusinessReportRow)
        .find({ where: { reporterUserId: userId }, order: { createdAt: 'ASC' } }),
      this.dataSource
        .getRepository(VerificationRow)
        .find({ where: { submittedBy: userId }, order: { createdAt: 'ASC' } }),
    ]);

    return {
      ownedBusinesses: owned.map((row) => ({
        id: row.id,
        name: row.name,
        slug: row.slug,
        status: row.status,
        claimedAt: row.claimedAt?.toISOString() ?? null,
      })),
      submissions: submissions.map((row) => ({
        id: row.id,
        kind: row.kind,
        status: row.status,
        contactEmail: row.contactEmail,
        createdAt: row.createdAt.toISOString(),
      })),
      reports: reports.map((row) => ({
        id: row.id,
        businessId: row.businessId,
        kind: row.kind,
        createdAt: row.createdAt.toISOString(),
      })),
      verifications: verifications.map((row) => ({
        id: row.id,
        kind: row.kind,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }
}
