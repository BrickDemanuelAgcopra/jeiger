/* oxlint-disable no-await-in-loop -- contributors run one at a time on purpose;
   see `eraseAll`. Four stores hammered concurrently by a batch of a hundred
   accounts is how a nightly sweep becomes an incident. */
/**
 * Who answers for what, when a person exercises a data right (`AUTH-6`,
 * PDD §15).
 *
 * PDD §15 requires "GDPR/CCPA export jobs, 28-day soft delete then hard erasure
 * across Postgres, Cassandra, search and object store". The obvious
 * implementation — one service that knows every table — is the one CLAUDE.md
 * forbids: a module must never read another module's tables. It is also the
 * implementation that rots, because every later prompt that stores something
 * about a person would have to remember to edit a file in `modules/identity`,
 * and *nothing would fail if it did not*. An export would quietly omit those
 * rows and an erasure would quietly leave them, which are the same bug seen
 * from two directions.
 *
 * So both rights are a **registry**, exactly like `ModeEligibilityRegistry` is
 * for PDD §6 step 3. A module that holds data about a person registers a
 * contributor in its own `onModuleInit`:
 *
 * ```ts
 * onModuleInit(): void {
 *   this.dataRights.register({
 *     name: 'notification',
 *     erase: async (userId) => ({ removed: { inbox_items: … } }),
 *     exportFor: async (userId) => ({ preferences: …, inbox: … }),
 *   });
 * }
 * ```
 *
 * and the identity module's jobs fan out across whatever is registered. It
 * lives in `infra/` rather than in a domain module because both halves — the
 * module that runs the sweep and the modules that contribute — must be able to
 * see it, and `infra` is the layer they all already depend on. Same shelf as
 * `EventBusPublisher` and `@OnDomainEvent()`, and for the same reason:
 * cross-module coordination with no domain of its own.
 *
 * **A contributor that throws does not stop the others.** For an erasure the
 * alternative would let one module's outage strand an account whose PostgreSQL
 * rows are already gone — the worst of both outcomes. Failures are collected,
 * reported to the caller, and it is the caller that decides: `ErasureService`
 * keeps the account findable and lets the job retry, while an export records
 * the gap rather than shipping a document that silently omits a module.
 */

import { Injectable, Logger } from '@nestjs/common';

import type { DataRightsContributor, ErasureOutcome } from './data-rights.types.js';

/** What one contributor did, or why it did not. */
export interface ContributorResult {
  readonly name: string;
  readonly ok: boolean;
  readonly removed: Readonly<Record<string, number>>;
  /**
   * Rows a contributor changed rather than removed — P19's unclaimed business
   * listings. Carried through so the receipt can say "released, not deleted"
   * rather than reporting a silent zero. Absent for every contributor whose
   * honest answer is a deletion.
   */
  readonly retained?: Readonly<Record<string, number>>;
  readonly error?: string;
}

/** One contributor's export section, or the reason it is missing. */
export interface ContributedSection {
  readonly name: string;
  readonly ok: boolean;
  readonly data: unknown;
  readonly error?: string;
}

@Injectable()
export class DataRightsRegistry {
  private readonly logger = new Logger(DataRightsRegistry.name);
  private readonly contributors = new Map<string, DataRightsContributor>();

  /**
   * Register one module. Called from the contributor's `onModuleInit`.
   *
   * Keyed by name, so a module registering twice — a hot reload, a test that
   * builds the graph again — replaces rather than duplicates its own entry.
   */
  register(contributor: DataRightsContributor): void {
    if (this.contributors.has(contributor.name)) {
      this.logger.warn(`data-rights contributor "${contributor.name}" was registered again`);
    }
    this.contributors.set(contributor.name, contributor);
  }

  /** The registered names, for the boot log and for the coverage test. */
  registered(): readonly string[] {
    return [...this.contributors.keys()].toSorted();
  }

  /**
   * Run every contributor's erasure. Never throws; the caller reads the results.
   *
   * Sequential rather than parallel: an erasure is rare and unhurried, and four
   * stores being hammered concurrently by a batch of a hundred accounts is a
   * way to turn a nightly sweep into an incident.
   */
  async eraseAll(userId: string): Promise<ContributorResult[]> {
    const results: ContributorResult[] = [];

    for (const contributor of this.contributors.values()) {
      try {
        const outcome: ErasureOutcome = await contributor.erase(userId);
        results.push({
          name: contributor.name,
          ok: true,
          removed: outcome.removed,
          ...(outcome.retained === undefined ? {} : { retained: outcome.retained }),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(
          `data-rights contributor "${contributor.name}" failed to erase: ${message}`,
        );
        results.push({ name: contributor.name, ok: false, removed: {}, error: message });
      }
    }

    return results;
  }

  /** Every contributor's export section. Never throws; a failure is recorded. */
  async exportAll(userId: string): Promise<ContributedSection[]> {
    const sections: ContributedSection[] = [];

    for (const contributor of this.contributors.values()) {
      try {
        sections.push({
          name: contributor.name,
          ok: true,
          data: await contributor.exportFor(userId),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(
          `data-rights contributor "${contributor.name}" failed to export: ${message}`,
        );
        // Recorded rather than dropped: a subject-access response with a hole in
        // it that says so is answerable; one that silently omits a module is not.
        sections.push({ name: contributor.name, ok: false, data: null, error: message });
      }
    }

    return sections;
  }
}
