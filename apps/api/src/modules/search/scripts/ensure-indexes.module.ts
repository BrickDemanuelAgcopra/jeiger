/**
 * The composition root of `db:migrate:search` — the graph that puts the index
 * templates and nothing else (PDD §16 "pre-deploy jobs", §11; TASK-108j).
 *
 * The script used to boot `IndexerModule`, and that is the whole `indexer`
 * deployable: `SearchModule.forRoot({ indexer: true })` brings
 * `BullModule.registerQueue({ name: 'indexer' })`, `IndexerProcessor` and
 * `IndexerScheduler`. So the release's migration hook upserted the two daily
 * schedules and **took a due job off the indexer queue** — the staging pre-run
 * of 2026-10-13 dead-lettered `search.related-queries` with `No metadata for
 * "ConfigSetting"` as the context closed under it, and still exited 0. A
 * migration step doing queue work is a step whose effect depends on what the
 * queue happened to hold.
 *
 * What putting a template actually needs is `SearchIndexService`, whose three
 * dependencies decide the rest of this list:
 *
 *  - `OpenSearchService` — `OpenSearchModule`.
 *  - `ConfigStore`, because `buildIndexTemplate` reads `search.synonyms` and
 *    `search.vector` (the reason the script is a Nest graph at all) —
 *    `ConfigModule`, which reads PostgreSQL through `DatabaseModule` and caches
 *    in Redis through `RedisModule`. `DataRightsModule` and `StagingSeedModule`
 *    are here only because `ConfigModule` registers contributors into both in
 *    its own `onModuleInit`, the sentence `NotificationWorkerModule` records.
 *  - `DocumentEmbedder`, which the service asks whether the mapping carries a
 *    vector. With no `AiModule` here it answers "no vectors" — which is what it
 *    answered inside `IndexerModule` too, since that root has no `AiModule`
 *    either; the dimension comes from `search.vector` either way.
 *
 * **Deliberately absent: `QueueModule`, `EventBusModule` and `SearchModule`.**
 * Without `QueueModule` there is no BullMQ connection to register a schedule or
 * a worker on, and without `SearchModule` there is no CDC consumer to join a
 * consumer group. `ensure-indexes.module.test.ts` holds both, and fails if this
 * root is pointed back at `IndexerModule`.
 *
 * `IndexerEnvModule` because the job runs with the env the indexer runs with —
 * the chart hands the migrate container the same Secret keys.
 */

import { Module } from '@nestjs/common';

import { IndexerEnvModule } from '../../../env/indexer-env.module.js';
import { DataRightsModule } from '../../../infra/data-rights/data-rights.module.js';
import { DatabaseModule } from '../../../infra/database/database.module.js';
import { OpenSearchModule } from '../../../infra/opensearch/opensearch.module.js';
import { RedisModule } from '../../../infra/redis/redis.module.js';
import { StagingSeedModule } from '../../../infra/staging-seed/staging-seed.module.js';
import { ConfigModule } from '../../config/config.module.js';
import { DocumentEmbedder } from '../index/document-embedder.service.js';
import { SearchIndexService } from '../index/search-index.service.js';

@Module({
  imports: [
    IndexerEnvModule,
    RedisModule,
    DatabaseModule,
    OpenSearchModule,
    DataRightsModule,
    StagingSeedModule,
    ConfigModule,
  ],
  providers: [DocumentEmbedder, SearchIndexService],
})
export class EnsureIndexesModule {}
