/**
 * Who offers which data to the licensing catalogue (TASK-106d · `MON-3`;
 * ADR-165 §2).
 *
 * Feature map §39 licenses "reviews, location data, product/event/attendance
 * insights" — every one of them another module's rows. A service here that
 * read them would be the cross-module table read CLAUDE.md forbids, so a
 * dataset's source is a **registry**, the `AnalyticsSourceRegistry` shape: an
 * owning module registers a descriptor and a pager over its own tables,
 *
 * ```ts
 * onModuleInit(): void {
 *   this.datasets?.register({ source: REVIEW_RATINGS_SOURCE, page: (after, limit) => … });
 * }
 * ```
 *
 * and a release reads it page by page. The owner answers **facts** — one per
 * person and thing, with dimensions already coarse — and this module alone
 * decides who is counted (consent), how many make a cell (`k`) and what leaves
 * (never the subject id).
 *
 * **A source whose columns read as identifiers is refused**, logged and not
 * registered: a datasets row can only name columns its source declares, so a
 * refused source is one nobody can select an identifier from. Refusing loudly
 * at registration rather than throwing keeps a wrong declaration in one module
 * from taking the process down; `data-licensing.test.ts` proves the refusal.
 *
 * The registry is dependency-free and `@Global()` through
 * `DataLicensingSourcesModule`, and owners inject it `@Optional()`: a root
 * that composes `content` without data licensing (the indexer) simply has no
 * catalogue to contribute to.
 */

import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { DatasetSourceSchema, type DatasetFact, type DatasetSource } from '@jeiger/contracts';

export interface DatasetFactPage {
  readonly facts: readonly DatasetFact[];
  /** The cursor after this page, or `null` when it was the last. */
  readonly next: string | null;
}

export interface DatasetSourceContributor {
  readonly source: DatasetSource;
  /**
   * One page of facts after `after`, in an order that is stable across pages.
   * Rejects when it cannot answer — a partial release would be delivered as
   * the whole.
   */
  page(after: string | null, limit: number): Promise<DatasetFactPage>;
}

@Injectable()
export class DatasetSourceRegistry {
  private readonly logger = new Logger(DatasetSourceRegistry.name);
  private readonly contributors = new Map<string, DatasetSourceContributor>();

  /**
   * Register one source. A second registration under the same key replaces the
   * first with a warning (a dynamic module can be instantiated twice in one
   * process — PRD §12 q717). Answers whether it was registered.
   */
  register(contributor: DatasetSourceContributor): boolean {
    const parsed = DatasetSourceSchema.safeParse(contributor.source);
    if (!parsed.success) {
      this.logger.error(
        `dataset source "${String(contributor.source.key)}" was refused: ` +
          parsed.error.issues.map((issue) => issue.message).join('; '),
      );
      return false;
    }
    if (this.contributors.has(contributor.source.key)) {
      this.logger.warn(`dataset source "${contributor.source.key}" was registered again`);
    }
    this.contributors.set(contributor.source.key, contributor);
    return true;
  }

  get(key: string): DatasetSourceContributor | undefined {
    return this.contributors.get(key);
  }

  sources(): DatasetSource[] {
    return [...this.contributors.values()]
      .map((contributor) => contributor.source)
      .toSorted((a, b) => a.key.localeCompare(b.key));
  }
}

/** The registry alone, global, so an owner can contribute without importing the module. */
@Global()
@Module({ providers: [DatasetSourceRegistry], exports: [DatasetSourceRegistry] })
export class DataLicensingSourcesModule {}
