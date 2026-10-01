/**
 * Abuse detection over the meter (P91b · feature map §39 "abuse controls";
 * ADR-119 §5; PRD §12 q762).
 *
 * Reads the detector signals (`api_usage_signals_daily`) for **today and
 * yesterday** (UTC), asks `detectApiAbuse` — a pure function in
 * `@jeiger/contracts` — what each application's day shows, and files each
 * finding with Trust & Safety through `TRUST_DETECTIONS`. P64's three rules:
 *
 * 1. **Nothing is asked until somebody decides a number.** Both thresholds ship
 *    unset (P85b), and the scan returns before reading a row while none is set.
 * 2. **A finding is recorded before it is filed, and once.** `api_abuse_detections`
 *    is unique on `(application_id, day, kind)`, so the hourly rescan of the same
 *    day inserts nothing, and only an inserted row is filed — a case is never
 *    opened twice for one finding. A filing failure leaves a row with
 *    `case_id NULL` that the console reads as "not filed".
 * 3. **The scan says what it saw, and decides nothing.** The case is about the
 *    **business** that owns the application (`CaseEntityType` has no API
 *    application, and the business is who a moderator can act on); its evidence
 *    is the count, the threshold and the application id. Suspending the
 *    application is an administrator's `/admin/api/applications/:id/suspend`;
 *    nothing here suspends, throttles or revokes (the grep test in
 *    `api-abuse-scan.test.ts` holds this folder to that).
 *
 * P100h · a **Pro Network's** application is scanned the same way and its
 * finding recorded with its `network_id`, but **not filed**: `CaseEntityType`
 * has no `network`, and filing it against the founder (a person) or a member
 * group would put somebody else on trial (PRD §12 q923). The finding stays in
 * `/admin/api/detections` with `case_id NULL`, where an administrator can
 * suspend the application.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  apiAbuseScanConfigured,
  detectApiAbuse,
  type ApiAbuseThresholds,
  type ApiUsageSignal,
} from '@jeiger/contracts';

import { ConfigStore } from '../../../config/config-store.service.js';
import {
  TRUST_DETECTIONS,
  type TrustDetectionsPort,
} from '../../../trust/detections/trust-detections.port.js';
import { ApiBillingStore } from '../billing/api-billing.store.js';
import { ownerOf } from '../public-api.owner.js';
import type { ApiOwner } from '../public-api.types.js';

export const API_ABUSE_DETECTOR = 'public_api.abuse_scan';

export interface AbuseScanSummary {
  readonly days: readonly string[];
  readonly findings: number;
  readonly filed: number;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'unknown error';

@Injectable()
export class ApiAbuseScanService {
  private readonly logger = new Logger(ApiAbuseScanService.name);

  constructor(
    private readonly store: ApiBillingStore,
    private readonly config: ConfigStore,
    @Optional() @Inject(TRUST_DETECTIONS) private readonly trust?: TrustDetectionsPort,
  ) {}

  async scan(now = new Date()): Promise<AbuseScanSummary> {
    const thresholds = await this.thresholds();
    if (thresholds === null || !apiAbuseScanConfigured(thresholds)) {
      return { days: [], findings: 0, filed: 0 };
    }
    const today = now.toISOString().slice(0, 10);
    const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
    const days = [yesterday, today];

    let findings = 0;
    let filed = 0;
    for (const day of days) {
      // oxlint-disable-next-line no-await-in-loop -- two days, read in order.
      const rows = await this.store.signalsOn(day);
      const byApplication = new Map<
        string,
        { owner: ApiOwner; counts: Partial<Record<ApiUsageSignal, number>> }
      >();
      for (const row of rows) {
        const entry = byApplication.get(row.applicationId) ?? {
          owner: ownerOf(row),
          counts: {},
        };
        entry.counts[row.signal] = row.count;
        byApplication.set(row.applicationId, entry);
      }
      for (const [applicationId, { owner, counts }] of byApplication) {
        for (const finding of detectApiAbuse(counts, thresholds)) {
          // oxlint-disable-next-line no-await-in-loop -- one insert (and at most one filing) per finding.
          const recorded = await this.store.recordDetection({
            applicationId,
            owner,
            day,
            kind: finding.kind,
            observed: finding.observed,
            threshold: finding.threshold,
          });
          if (recorded === null) continue;
          findings += 1;
          // oxlint-disable-next-line no-await-in-loop
          if (await this.file(recorded.id, applicationId, owner, day, finding)) filed += 1;
        }
      }
    }
    if (findings > 0) {
      this.logger.log(`API abuse scan: ${String(findings)} finding(s), ${String(filed)} filed`);
    }
    return { days, findings, filed };
  }

  /** Unset — or unreadable — is "no rule": a detector that cannot read its number asks nothing. */
  private async thresholds(): Promise<ApiAbuseThresholds | null> {
    try {
      return await this.config.get('public_api.abuse_thresholds');
    } catch {
      return null;
    }
  }

  private async file(
    detectionId: string,
    applicationId: string,
    owner: ApiOwner,
    day: string,
    finding: { kind: string; signal: string; observed: number; threshold: number },
  ): Promise<boolean> {
    if (owner.type !== 'business') {
      this.logger.warn(
        `API finding ${detectionId} is a network's (${owner.id}); recorded, not filed (q923)`,
      );
      return false;
    }
    if (this.trust === undefined) {
      this.logger.warn(`TRUST_DETECTIONS is not available; API finding ${detectionId} not filed`);
      return false;
    }
    try {
      const reason = await this.config.get('public_api.abuse_report_reason');
      const filed = await this.trust.open({
        entityType: 'business',
        entityId: owner.id,
        reason,
        detector: API_ABUSE_DETECTOR,
        note:
          `API application ${applicationId} recorded ${String(finding.observed)} ` +
          `${finding.signal === 'rate_limited' ? 'rate-limited calls' : 'paged list calls'} on ${day} ` +
          `(the ${finding.kind} threshold is ${String(finding.threshold)}).`,
        evidence: [
          { kind: 'text', refId: applicationId, value: `api application ${applicationId}` },
          { kind: 'text', refId: detectionId, value: `api finding ${finding.kind} ${day}` },
        ],
      });
      await this.store.citeCase(detectionId, filed.caseId);
      return true;
    } catch (error) {
      this.logger.error(`could not file API finding ${detectionId}: ${messageOf(error)}`);
      return false;
    }
  }
}
