/**
 * PDD §17's "entitlement deny reasons" panel (P40 · TASK-040).
 *
 * ## Why this one panel is worth an instrument
 *
 * Every other number on the API dashboard describes what the platform *did*.
 * This one describes what it refused, and refusals are the failures nobody
 * reports: a user who cannot create a Date Event does not file a ticket saying
 * "`can()` returned `deny('mode')`", they leave. PDD §6 closes `DENY_REASONS` at
 * six, and the mix between those six is a product signal as much as an
 * operational one — a spike in `flag` after a deploy is a rollout that went
 * backwards, a spike in `geo` is an eligibility rule somebody wrote too widely,
 * and a steady floor of `plan` is the upgrade funnel working as designed.
 *
 * ## Cardinality
 *
 * `feature_key` × `decision` × `reason` — the first is `FeatureKey`, a closed
 * enum in `@jeiger/contracts`; the second is two values; the third is seven
 * (six reasons plus `none`). Bounded by construction, and bounded by *the same*
 * construction the pipeline itself is: there is no way to record a value here
 * that `can()` could not have returned.
 *
 * Deliberately **no user id and no country**. "Which users are being denied" is
 * a question for the audit trail and the log line, and either label would make
 * one time series per account.
 */

import type { Decision, FeatureKey } from '@jeiger/contracts';
import { Injectable, Optional } from '@nestjs/common';
import { metrics, type Counter, type Meter } from '@opentelemetry/api';

import { METER_NAMES, METRICS } from '../../../telemetry/metrics.constants.js';

/** The `reason` recorded when the answer was yes. */
export const ALLOWED_REASON = 'none';

@Injectable()
export class EntitlementMetrics {
  private readonly decisions: Counter;

  /**
   * @param meter injected by the tests; `@Optional()` is what lets the default
   * be reached through Nest's container. See `NotificationMetrics` for the whole
   * argument — a `Meter` is an interface with no injection token.
   */
  constructor(@Optional() meter: Meter = metrics.getMeter(METER_NAMES.entitlement)) {
    this.decisions = meter.createCounter(METRICS.entitlementDecisions.name, {
      description:
        'Every answer the PDD §6 pipeline gave, by feature key and — when it said no — ' +
        'by which of the six steps refused.',
    });
  }

  /** One resolved decision. Called from `EntitlementResolver.decide` and nowhere else. */
  record(featureKey: FeatureKey, decision: Decision): void {
    this.decisions.add(1, {
      feature_key: featureKey,
      decision: decision.allowed ? 'allow' : 'deny',
      reason: decision.allowed ? ALLOWED_REASON : decision.reason,
    });
  }
}
