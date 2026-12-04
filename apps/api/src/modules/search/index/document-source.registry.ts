/**
 * Who builds the document for each index (PDD §11).
 *
 * The indexer has to turn "business 7 changed" into a document, and the obvious
 * implementation — a service in `modules/search` that reads `businesses`,
 * `products`, `groups`, `events` and `profiles` — is the one CLAUDE.md forbids
 * outright. It is also the implementation that rots: every later prompt that
 * adds an indexable entity would have to edit a file in `modules/search`, and
 * *nothing would fail if it forgot*. The entity would simply never appear in
 * search, which is a bug nobody notices until somebody complains they cannot
 * find their own listing.
 *
 * So it is a **registry**, the shape `DataRightsRegistry`,
 * `ModeEligibilityRegistry` and `MediaOwnerRegistry` already use. The module
 * that owns an entity registers a source in its own `onModuleInit`:
 *
 * ```ts
 * onModuleInit(): void {
 *   this.sources.register({
 *     index: 'business',
 *     load: async (ids) => …,
 *     scan: async (cursor, size) => …,
 *   });
 * }
 * ```
 *
 * ## Two methods, and both are required for a reason
 *
 * `load` answers change-data-capture: given ids, give me documents. `scan`
 * answers a full reindex: walk everything, in a stable order, in pages. They
 * are one interface — like `erase` and `exportFor` — because a source that
 * implemented only the first would index every *future* change and never the
 * rows that already exist, which is a half-built index that looks like a
 * working one.
 *
 * `load` returning `null` for an id means **delete that document**. One value
 * for "unpublished", "archived", "made private" and "gone", because from here
 * they are one instruction; asking the source to distinguish them would mean
 * this module learning what each module's states mean.
 *
 * ## An index with no source is inert, and says so once
 *
 * `group`, `event` and `people` had no source until P42, P43 and P65 claimed
 * them (`people` from `modules/dating`, built over `DATING_PROFILES`). Their
 * mappings and their CDC subscriptions shipped first — a consumer group that
 * starts reading on the day groups ship would miss every group created before
 * it — and an event for an index nobody claims is acknowledged and dropped.
 * Silently dropping it would hide a *misregistered* source, so the first such
 * event per index is logged.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { SearchEntityType } from '@jeiger/contracts';

import type { SearchDocumentOrDeletion } from './search-document.types.js';

/** One page of a full-index walk. */
export interface DocumentScanPage {
  readonly ids: readonly string[];
  /**
   * Where to resume, or `null` at the end.
   *
   * Opaque to the registry and to the reindex service: a source may page by
   * primary key, by a keyset tuple or by whatever its own table makes cheap.
   * What it must be is *stable* — a walk that revisited or skipped rows would
   * make the stale sweep delete live documents.
   */
  readonly cursor: string | null;
}

export interface SearchDocumentSource {
  readonly index: SearchEntityType;
  /**
   * Documents for these ids, in the same order, with `null` where the entity
   * should not be in the index.
   *
   * The array must be the same length as `ids`. An id the source has never
   * heard of is `null`, not a missing element — a shorter array would silently
   * misalign every document after it.
   */
  load(ids: readonly string[]): Promise<readonly SearchDocumentOrDeletion[]>;
  /** The next page of ids to index, from `cursor` (`null` to start). */
  scan(cursor: string | null, size: number): Promise<DocumentScanPage>;
  /**
   * The ids in this index whose document depends on an entity of **another**
   * index (PRD §12 q69, TASK-257).
   *
   * A product's document is `null` unless its listing is `published`, so a
   * listing that is suspended, removed or restored changes every one of its
   * products' documents without touching a product row. Keyed by the parent's
   * index; the CDC consumer asks it after the parent's own document is written.
   * Every status is answered, as `scan` does: whether a child belongs in the
   * index is `load`'s decision.
   */
  readonly dependents?: Partial<
    Record<SearchEntityType, (parentId: string) => Promise<readonly string[]>>
  >;
}

/** A source whose documents depend on another index's entity, and how to name them. */
export interface DependentSource {
  readonly source: SearchDocumentSource;
  readonly childrenOf: (parentId: string) => Promise<readonly string[]>;
}

@Injectable()
export class SearchDocumentRegistry {
  private readonly logger = new Logger(SearchDocumentRegistry.name);
  private readonly sources = new Map<SearchEntityType, SearchDocumentSource>();
  /** Indexes already reported as unclaimed, so the log line appears once. */
  private readonly reportedMissing = new Set<SearchEntityType>();

  /**
   * Register one index's source. Called from the contributor's `onModuleInit`.
   *
   * Keyed by index, so a module registering twice — a hot reload, a test that
   * builds the graph again — replaces rather than duplicates. Two *different*
   * modules claiming one index is a wiring mistake worth saying out loud: the
   * second would silently win, and half the index would come from each.
   */
  register(source: SearchDocumentSource): void {
    if (this.sources.has(source.index)) {
      this.logger.warn(`search document source for "${source.index}" was registered again`);
    }
    this.sources.set(source.index, source);
  }

  /** The source for one index, or `undefined` while nothing claims it. */
  sourceFor(index: SearchEntityType): SearchDocumentSource | undefined {
    const source = this.sources.get(index);
    if (source === undefined && !this.reportedMissing.has(index)) {
      this.reportedMissing.add(index);
      this.logger.log(
        `No document source for "${index}"; its index is not maintained in this process.`,
      );
    }
    return source;
  }

  /**
   * Every source whose documents depend on an entity of `parent`, with the
   * lookup that names the children.
   */
  dependentsOf(parent: SearchEntityType): readonly DependentSource[] {
    const found: DependentSource[] = [];
    for (const source of this.sources.values()) {
      const childrenOf = source.dependents?.[parent];
      if (childrenOf !== undefined) found.push({ source, childrenOf });
    }
    return found;
  }

  /** The claimed indexes, for the boot log and for the composition test. */
  registered(): readonly SearchEntityType[] {
    return [...this.sources.keys()].toSorted();
  }
}
