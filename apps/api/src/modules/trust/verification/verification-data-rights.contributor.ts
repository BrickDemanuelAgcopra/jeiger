/**
 * `AUTH-6` for P70's two tables: `person_verifications` and
 * `location_spoof_findings`.
 *
 * **Erasure deletes both.** An attempt is a record *about* the person — a
 * selfie's score, a document's type and country — and nothing about it is the
 * platform's own accounting. The selfie itself is a `media` row owned by the
 * account, which the media contributor erases; a case an under-age signal or a
 * spoof finding opened is a `cases` row, which follows the trust contributor's
 * rules.
 *
 * **The export is what the person could be told anyway**: each attempt's
 * kind, status, refusal and dates, and each finding's day and signals. Not the
 * reviewer's note (internal deliberation, the line `TrustDataRightsContributor`
 * draws) and not the compare score (a vendor's number, not a statement about
 * them).
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { PersonVerificationStore } from './person-verification.store.js';

@Injectable()
export class VerificationDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: PersonVerificationStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'trust_verification',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const removed = await this.store.eraseFor(userId);
    return { removed: { person_verifications_and_findings: removed }, retained: {} };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const [attempts, findings] = await Promise.all([
      this.store.forUser(userId),
      this.store.findingsFor(userId),
    ]);
    return {
      verifications: attempts.map((row) => ({
        kind: row.kind,
        status: row.status,
        rejectionCode: row.rejectionCode,
        documentType: row.documentType,
        documentCountry: row.documentCountry,
        createdAt: row.createdAt.toISOString(),
        decidedAt: row.decidedAt?.toISOString() ?? null,
        revokedAt: row.revokedAt?.toISOString() ?? null,
      })),
      locationSpoofFindings: findings.map((row) => ({
        day: row.findingDay,
        signals: row.signals,
      })),
    };
  }
}
