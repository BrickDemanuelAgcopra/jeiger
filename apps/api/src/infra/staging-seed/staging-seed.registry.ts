/* oxlint-disable no-await-in-loop -- contributors run one at a time by
   construction: a later one reads the ids an earlier one published. */
/**
 * Who seeds what, when a staging environment is filled in.
 *
 * P41 · TASK-041a · PDD §19 step 1.
 *
 * `@Global()` through {@link StagingSeedModule}, so a module registers its
 * contributor by injecting this and importing nothing — the same arrangement as
 * `DataRightsRegistry` and `ModeEligibilityRegistry`.
 *
 * ## A contributor that throws stops the run, and that is the opposite of the
 * data-rights registry's choice
 *
 * `DataRightsRegistry` collects failures and carries on, because one module's
 * outage must not strand an account whose PostgreSQL rows are already gone.
 * Here the trade is reversed: the contributors are **ordered and dependent** —
 * the role grants need the accounts, the products need the media — so
 * continuing past a failure produces a half-seeded environment whose later
 * contributors either fail with confusing errors or, worse, succeed against
 * missing subjects. A staging seed is also cheap to rerun, which a live
 * erasure is not.
 *
 * So: fail fast, report what had already been written, and let the operator run
 * it again after fixing the cause. Every contributor is idempotent, which is
 * what makes that safe.
 */

import { Injectable, Logger } from '@nestjs/common';

import { StagingSeedLedger } from './staging-seed.ledger.js';
import type { StagingSeedContributor, StagingSeedOutcome } from './staging-seed.types.js';

/** What one contributor did. */
export interface StagingSeedResult {
  readonly name: string;
  readonly written: Readonly<Record<string, number>>;
  readonly deferred: Readonly<Record<string, string>>;
  readonly durationMs: number;
}

/** Thrown when a contributor declares a `need` nothing published. */
export class UnmetSeedDependencyError extends Error {
  constructor(
    readonly contributor: string,
    readonly kind: string,
  ) {
    super(
      `Staging seed contributor "${contributor}" needs "${kind}" handles and none were published. ` +
        'Either its `order` puts it before the contributor that publishes them, or that ' +
        'contributor is not in the module graph this process built.',
    );
    this.name = 'UnmetSeedDependencyError';
  }
}

/** Thrown when a contributor fails, carrying what had already been written. */
export class StagingSeedFailedError extends Error {
  constructor(
    readonly contributor: string,
    readonly completed: readonly StagingSeedResult[],
    override readonly cause: unknown,
  ) {
    super(
      `Staging seed contributor "${contributor}" failed: ` +
        (cause instanceof Error ? cause.message : String(cause)),
    );
    this.name = 'StagingSeedFailedError';
  }
}

@Injectable()
export class StagingSeedRegistry {
  private readonly logger = new Logger(StagingSeedRegistry.name);
  private readonly contributors = new Map<string, StagingSeedContributor>();

  /**
   * Register one module. Called from the contributor's `onModuleInit`.
   *
   * Keyed by name, so a module registering twice — a test that builds the graph
   * again, a hot reload — replaces rather than duplicates its own entry.
   */
  register(contributor: StagingSeedContributor): void {
    if (this.contributors.has(contributor.name)) {
      this.logger.warn(`staging-seed contributor "${contributor.name}" was registered again`);
    }
    this.contributors.set(contributor.name, contributor);
  }

  /** The registered names in run order, for the report and the coverage test. */
  registered(): readonly string[] {
    return this.ordered().map((contributor) => contributor.name);
  }

  private ordered(): readonly StagingSeedContributor[] {
    return [...this.contributors.values()].toSorted((left, right) => {
      // Name as the tiebreak, so two contributors sharing an `order` still run
      // in a stable sequence rather than in Map-insertion order — which depends
      // on which module Nest instantiated first and is therefore not stable
      // across a refactor.
      if (left.order !== right.order) return left.order - right.order;
      return left.name.localeCompare(right.name);
    });
  }

  /**
   * Run every contributor in order.
   *
   * @throws {StagingSeedFailedError} on the first failure, carrying the results
   * of everything that had already succeeded — because "it stopped at
   * `business`" is only actionable alongside "and `geo`, `taxonomy` and
   * `identity` had already written these rows".
   */
  async seedAll(): Promise<readonly StagingSeedResult[]> {
    const ledger = new StagingSeedLedger();
    const results: StagingSeedResult[] = [];

    for (const contributor of this.ordered()) {
      for (const kind of contributor.needs ?? []) {
        if (!ledger.has(kind)) throw new UnmetSeedDependencyError(contributor.name, kind);
      }

      const startedAt = Date.now();
      let outcome: StagingSeedOutcome;
      try {
        outcome = await contributor.seed(ledger);
      } catch (error) {
        throw new StagingSeedFailedError(contributor.name, results, error);
      }

      results.push({
        name: contributor.name,
        written: outcome.written,
        deferred: outcome.deferred ?? {},
        durationMs: Date.now() - startedAt,
      });
    }

    return results;
  }
}
