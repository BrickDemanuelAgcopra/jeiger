/**
 * `POLICY_SCAN` — feature map §31 row 5's "queues with policy scan".
 *
 * > "Group approval queue & business submission queue | Queues with policy
 * > scan"
 *
 * A queue owner — `modules/business`'s submissions today, `modules/group`'s
 * approvals from P42 — hands the text somebody submitted to this port and gets
 * back findings to show the reviewer. The scan **never blocks**: it annotates,
 * so a human looks harder at the right item. A rules-only pass that could
 * refuse a business listing would refuse the wrong ones, and refusing is what
 * the queue exists for.
 *
 * A port rather than a service so that the two queue owners depend on one
 * method rather than on `modules/trust`, and so a unit test in either of them
 * can supply four lines instead of a config store.
 */

import type { CaseEntityType, ConfigContext, PolicyScanResult } from '@jeiger/contracts';

export const POLICY_SCAN = Symbol('POLICY_SCAN');

/** What a queue owner hands over. Fields, so a finding can say *where*. */
export interface PolicyScanSubject {
  /** What is being scanned — `business_submission`, `group`. Logged, not branched on. */
  readonly surface: string;
  /** Field name → the text somebody typed. */
  readonly fields: Readonly<Record<string, string | null | undefined>>;
  /**
   * The row this text belongs to, when it has one (P85b · `TS-3`).
   *
   * **Optional, and its absence is load-bearing.** A group submission is
   * scanned *before* the row exists — `GroupApprovalService.submit` calls this
   * and then inserts — so there is nothing for a case to be about, and a scan
   * with no subject can annotate a queue and can never open one. That is not a
   * gap: an item in an approval queue is already in front of a reviewer, which
   * is what a case would have achieved.
   *
   * A caller that *does* supply one — a review, a profile — gets the second
   * act: a score past `trust.detector_thresholds` opens a Trust & Safety case
   * through `TRUST_DETECTIONS`, once per detector per day.
   *
   * It also narrows *which* detectors are asked at all: `fake_review` is a
   * meaningless question about a group description, and a detector the subject
   * does not allow is never sent, never scored and never rendered
   * (`TRUST_DETECTOR_SUBJECTS`). With no subject, only the detectors that apply
   * to everything are asked.
   */
  readonly subject?:
    | {
        readonly entityType: CaseEntityType;
        readonly entityId: string;
      }
    | undefined;
}

export interface PolicyScanPort {
  /**
   * Findings, worst-confidence first.
   *
   * Never throws and never refuses: an unavailable scan answers with no
   * findings, because a queue that stops accepting submissions because a
   * detector was unwell is an outage caused by an advisory feature.
   *
   * `context` is where the *rules* resolve, not where the subject is: P42's
   * `moderation.prohibited_terms` is a `brand`-scoped row, and a deployment's
   * wordlist is not another's. Omitted resolves the global value, which is what
   * every caller before P42 did implicitly.
   */
  scan(subject: PolicyScanSubject, context?: ConfigContext): Promise<PolicyScanResult>;
}
