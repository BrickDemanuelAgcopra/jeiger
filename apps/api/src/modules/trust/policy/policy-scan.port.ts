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

import type { ConfigContext, PolicyScanResult } from '@jeiger/contracts';

export const POLICY_SCAN = Symbol('POLICY_SCAN');

/** What a queue owner hands over. Fields, so a finding can say *where*. */
export interface PolicyScanSubject {
  /** What is being scanned — `business_submission`, `group`. Logged, not branched on. */
  readonly surface: string;
  /** Field name → the text somebody typed. */
  readonly fields: Readonly<Record<string, string | null | undefined>>;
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
