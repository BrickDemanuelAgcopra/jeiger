/**
 * `modules/search` — indexing, query, filters, sponsored slots and query
 * analytics (`SRCH-1`, `SRCH-3`, `SRCH-5`, `BIZ-6`; PDD §4 `search`, §11;
 * feature map §5, §40 Discovery).
 *
 * ## What it exports, and what it deliberately does not
 *
 * Two **contributor seams** and two narrow read ports. `SearchDocumentRegistry`
 * — a module that owns an indexable entity registers a source in its own
 * `onModuleInit`, and that is the entire seam between this module and the five
 * others whose rows it indexes. Since P83c, `ViewerAffinityRegistry` beside it:
 * the same shape for the other question this module cannot answer about another
 * module's rows, which is what a viewer is interested in (`SRCH-4`). And since
 * P44 and P65, `VENUE_INDEX` and `PEOPLE_INDEX`.
 *
 * Nothing else leaves — no `SearchIndexService`, so no module can write a
 * document directly and bypass the source that is supposed to build it; no
 * `SearchService`, because a module that wanted to run a search should be
 * calling the same HTTP surface everybody else does.
 *
 * `@Global()`, for the reason `ConfigModule`, `FlagsModule` and `GeoModule`
 * are: the registry is a contributor seam, and requiring `BusinessModule` and
 * later `GroupModule`, `EventModule` and `ProfileModule` each to import this
 * one would be four import lines expressing nothing — and would make the
 * dependency point the wrong way, since search is downstream of all of them.
 *
 * ## `forRoot({ indexer })` is the split between two deployables
 *
 * PDD §16 makes `indexer` a deployable of its own precisely so that a rebuild
 * and the change-data-capture stream do not run inside `api-core`, and this is
 * where that is enforced.
 *
 *  - **`api-core` (`indexer: false`)** gets the two controllers, the query
 *    path, the slots and the analytics writer. It does *not* get the CDC
 *    consumer: `@OnDomainEvent` handlers are discovered from the container, so
 *    an API replica carrying one would join the consumer group and start
 *    indexing — which is the thing the separate image exists to prevent.
 *  - **`indexer` (`indexer: true`)** gets the CDC consumer, the reindex
 *    service, the BullMQ processor and its schedule. `BullModule.registerQueue`
 *    is what makes a `@Processor()` an actual worker; without it the reindex
 *    job would wait forever and nothing would say so — the failure
 *    `NotificationModule` records in the same words.
 *
 * `SearchIndexService` is in **both**, and that is deliberate rather than an
 * oversight: it is what puts the index templates and creates a missing index at
 * boot, so a fresh cluster is usable whichever process starts first, and it is
 * what the query path searches through.
 *
 * ## It has no `can()` gate
 *
 * Searching is not a capability anybody sells, so no route here carries
 * `@Requires`. The one filter that will be gated is `filters.advanced`, and it
 * belongs where the advanced filters are — `DATE-2`'s people search in P65.
 * `SearchController` records the argument.
 */

import { BullModule } from '@nestjs/bullmq';
import { Global, Module, type DynamicModule, type Provider } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AdminSearchController } from './admin-search.controller.js';
import { DiscoveryController } from './discovery/discovery.controller.js';
import { DiscoveryService } from './discovery/discovery.service.js';
import { RelatedQueriesBuilder } from './discovery/related-queries.builder.js';
import { RelatedQueriesService } from './discovery/related-queries.service.js';
import { SuggestedInterestsService } from './discovery/suggested-interests.service.js';
import { SearchAnalyticsService } from './analytics/search-analytics.service.js';
import { SearchCdcConsumer } from './cdc/search-cdc.consumer.js';
import { SearchFeaturedSlotRow } from './entities/search-featured-slot.entity.js';
import { SearchQueryStatRow } from './entities/search-query-stat.entity.js';
import { SearchRelatedQueryRow } from './entities/search-related-query.entity.js';
import { FeaturedSlotService } from './featured/featured-slot.service.js';
import { DocumentEmbedder } from './index/document-embedder.service.js';
import { SearchDocumentRegistry } from './index/document-source.registry.js';
import { SearchIndexService } from './index/search-index.service.js';
import { NaturalLanguageQueryService } from './query/nl-query.service.js';
import { QueryEmbeddingService } from './query/query-embedding.service.js';
import { ViewerAffinityRegistry } from './ranking/viewer-affinity.registry.js';
import { ViewerAffinityService } from './ranking/viewer-affinity.service.js';
import { SearchService } from './query/search.service.js';
import { SuggestService } from './query/suggest.service.js';
import { VoiceSearchService } from './query/voice-search.service.js';
import { VENUE_INDEX } from './query/venue-index.port.js';
import { PEOPLE_INDEX } from './query/people-index.port.js';
import { PeopleIndexService } from './query/people-index.service.js';
import { VenueIndexService } from './query/venue-index.service.js';
import { IndexerProcessor } from './reindex/indexer.processor.js';
import { IndexerScheduler } from './reindex/indexer.scheduler.js';
import { RebuildService } from './reindex/rebuild.service.js';
import {
  SearchDiscoveryProcessor,
  SearchDiscoveryScheduler,
} from './discovery/related-queries.jobs.js';
import { ReindexService } from './reindex/reindex.service.js';
import { SearchController } from './search.controller.js';
import { SEARCH_DISCOVERY_QUEUE } from './search.constants.js';

export interface SearchModuleOptions {
  /**
   * Whether this process maintains the indexes.
   *
   * `true` in the `indexer` deployable and nowhere else. Two processes
   * consuming the same CDC streams would not double-index — the consumer group
   * shares the work — but they would be two processes doing work PDD §16
   * assigns to one image, on hardware sized for something else.
   */
  readonly indexer: boolean;
  /**
   * Whether this process runs the nightly "People also search for" build.
   *
   * `true` in `api-worker` and nowhere else (TASK-108z). The build replaces
   * `search_related_queries` whole, so it needs a role that writes, and the
   * indexer's is SELECT-only by design: there, every run was refused.
   */
  readonly relatedQueriesBuild?: boolean;
}

@Global()
@Module({})
export class SearchModule {
  static forRoot(options: SearchModuleOptions): DynamicModule {
    const indexerProviders: Provider[] = options.indexer
      ? [SearchCdcConsumer, ReindexService, RebuildService, IndexerProcessor, IndexerScheduler]
      : [];
    // P83e · `SRCH-4`, in `api-worker` since TASK-108z: one search per
    // published phrase and then every pair compared, kept out of `api-core`,
    // and out of the indexer because it writes (`related-queries.jobs.ts`).
    const relatedQueriesProviders: Provider[] = options.relatedQueriesBuild
      ? [RelatedQueriesBuilder, SearchDiscoveryProcessor, SearchDiscoveryScheduler]
      : [];

    return {
      module: SearchModule,
      imports: [
        TypeOrmModule.forFeature([
          SearchFeaturedSlotRow,
          SearchQueryStatRow,
          SearchRelatedQueryRow,
        ]),
        // The registration that turns `@Processor('indexer')` into a running
        // worker. Only in the deployable that drains it.
        ...(options.indexer ? [BullModule.registerQueue({ name: 'indexer' })] : []),
        ...(options.relatedQueriesBuild
          ? [BullModule.registerQueue({ name: SEARCH_DISCOVERY_QUEUE })]
          : []),
      ],
      controllers: options.indexer
        ? []
        : [SearchController, DiscoveryController, AdminSearchController],
      providers: [
        SearchDocumentRegistry,
        /*
         * P83c · `SRCH-4`. In **both** deployables, unlike the query services
         * below it, because it is a *contributor seam*: `EventModule` and
         * `GroupModule` register in their own `onModuleInit`, and the indexer
         * carries both of them. A registry that existed only in `api-core`
         * would make every contributor's `onModuleInit` a resolution failure in
         * the other image.
         */
        ViewerAffinityRegistry,
        /*
         * P83b. In **both** deployables, for the reason `SearchIndexService`
         * is: `api-core` writes documents through the change-data-capture-free
         * paths too (the featured-slot refresh, a future admin write), and a
         * document that arrived without a vector in one process and with one in
         * the other would be an index half-embedded by which pod handled it.
         * With no `AiModule` in the graph it answers "no vectors" rather than
         * refusing to start.
         */
        DocumentEmbedder,
        SearchIndexService,
        FeaturedSlotService,
        SearchAnalyticsService,
        /*
         * P83b · `SRCH-2`'s query side. Only in the process that answers
         * searches: the indexer runs no query, and a service that embeds a
         * *phrase* in a deployable with no controller would be a dependency
         * nothing could reach.
         */
        ...(options.indexer
          ? []
          : [
              QueryEmbeddingService,
              NaturalLanguageQueryService,
              SuggestService,
              VoiceSearchService,
              // P83c. The *reader* of the registry, and query-side only: the
              // indexer never asks what a viewer is interested in.
              ViewerAffinityService,
              /*
               * P83e · `SRCH-4`'s discovery shelves. Query-side only, for the
               * reason above them: the indexer answers no request, and these
               * three exist to answer one.
               */
              DiscoveryService,
              SuggestedInterestsService,
              RelatedQueriesService,
            ]),
        SearchService,
        VenueIndexService,
        { provide: VENUE_INDEX, useExisting: VenueIndexService },
        // P65. The dating engine's one read of `people_index`, which `/search`
        // can never reach; `people-index.port.ts` says why it is a port.
        PeopleIndexService,
        { provide: PEOPLE_INDEX, useExisting: PeopleIndexService },
        ...indexerProviders,
        ...relatedQueriesProviders,
      ],
      exports: [SearchDocumentRegistry, ViewerAffinityRegistry, VENUE_INDEX, PEOPLE_INDEX],
    };
  }
}
