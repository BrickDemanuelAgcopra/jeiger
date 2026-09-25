/**
 * Who answers for which daily figures (P89 · `ANA-1`, `HOME-6`, `CS-9`, `MON-5`).
 *
 * Nearly every figure feature map §34 names already sits in some module's own
 * tables — reservations in `restaurant`, leads in `services`, the ledger in
 * `commerce`. A service in this module that queried them would be the
 * cross-module table read CLAUDE.md forbids, and the one that rots: every
 * later figure would mean editing a file here that knows another module's
 * schema. So the figures are a **registry**, the `DataRightsRegistry` and
 * `GroupSignalRegistry` shape:
 *
 * ```ts
 * onModuleInit(): void {
 *   this.analytics.register({ name: 'restaurant', factsFor: (from, until) => … });
 * }
 * ```
 *
 * and the nightly pass asks each contributor for one UTC day. The contributor
 * computes from its own rows and answers facts for the metrics the catalogue
 * files under its name (`ANALYTICS_METRICS[].source`); `validateSourceFacts`
 * drops anything else, so a contributor cannot write another module's figure.
 *
 * **A contributor that throws does not stop the others**, and its previous
 * figures stay: the pass records the failure on `analytics_rollup_runs` and
 * moves on, and the read model marks the day stale rather than zero.
 *
 * **What a process did not instantiate, it cannot ask.** The nightly pass runs
 * in `api-worker`; a module missing from `api-worker.module.ts` is a source
 * whose days are recorded as failed ("nothing registered"), which is visible,
 * rather than as zeros, which is not. `test/composition-roots.test.ts` holds
 * the worker to the list.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  analyticsMetric,
  isMoneyUnit,
  type AnalyticsFactDraft,
  type AnalyticsSourceName,
} from '@jeiger/contracts';

/** The sources that are owning modules, rather than the stream or the counter. */
export type AnalyticsContributorName = Exclude<AnalyticsSourceName, 'events' | 'active_users'>;

export interface AnalyticsSourceContributor {
  readonly name: AnalyticsContributorName;
  /**
   * Every fact for the UTC day `[from, until)`, from the contributor's own
   * tables. Rejects when it cannot answer — a partial answer would be written
   * as the truth.
   */
  factsFor(from: Date, until: Date): Promise<readonly AnalyticsFactDraft[]>;
}

@Injectable()
export class AnalyticsSourceRegistry {
  private readonly logger = new Logger(AnalyticsSourceRegistry.name);
  private readonly contributors = new Map<AnalyticsContributorName, AnalyticsSourceContributor>();

  /**
   * Register one module's source. A second registration under the same name
   * **replaces** the first with a warning — `DataRightsRegistry`'s posture, not
   * a refusal — because a dynamic module can be instantiated twice in one
   * process (`api-worker` builds `GameModule` twice; found by P89's live walk,
   * PRD §12 q717), and both instances answer the same facts from the same
   * tables. Throwing here took the whole worker down at boot.
   */
  register(contributor: AnalyticsSourceContributor): void {
    if (this.contributors.has(contributor.name)) {
      this.logger.warn(`analytics source "${contributor.name}" was registered again`);
    }
    this.contributors.set(contributor.name, contributor);
  }

  get(name: AnalyticsContributorName): AnalyticsSourceContributor | undefined {
    return this.contributors.get(name);
  }

  names(): AnalyticsContributorName[] {
    return [...this.contributors.keys()].toSorted();
  }
}

export interface ValidatedFacts {
  readonly valid: AnalyticsFactDraft[];
  /** Why each dropped fact was dropped, for one log line. */
  readonly rejected: string[];
}

/**
 * Keep only what `source` may write: its own catalogued metrics, for a subject
 * and a dimension the catalogue gives them, a currency exactly when the metric
 * is money, and a finite non-negative whole value.
 */
export function validateSourceFacts(
  source: AnalyticsSourceName,
  facts: readonly AnalyticsFactDraft[],
): ValidatedFacts {
  const valid: AnalyticsFactDraft[] = [];
  const rejected: string[] = [];
  for (const fact of facts) {
    const definition = analyticsMetric(fact.metric);
    const reason =
      definition === undefined
        ? 'not a catalogued metric'
        : definition.source !== source
          ? `belongs to ${definition.source}`
          : !definition.subjects.includes(fact.subjectType)
            ? `has no ${fact.subjectType} subject`
            : (fact.subjectType === 'platform') !== (fact.subjectId === null)
              ? 'subject id does not match subject type'
              : fact.dimKey !== '' && !definition.dimensions.includes(fact.dimKey)
                ? `has no ${fact.dimKey} dimension`
                : (fact.dimKey === '') !== (fact.dimValue === '')
                  ? 'dimension key and value disagree'
                  : isMoneyUnit(definition.unit) !== /^[A-Z]{3}$/u.test(fact.currency)
                    ? 'currency does not match the unit'
                    : !Number.isFinite(fact.value) || fact.value < 0
                      ? 'value is not a non-negative number'
                      : null;
    if (reason === null) valid.push({ ...fact, value: Math.round(fact.value) });
    else rejected.push(`${fact.metric}: ${reason}`);
  }
  return { valid, rejected };
}
