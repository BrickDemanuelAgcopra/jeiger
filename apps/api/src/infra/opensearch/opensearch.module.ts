/**
 * OpenSearch — every search index (PDD §5.1, §11; ADR-004).
 *
 * Global, because `search`, the `indexer` worker, `dating` (people_index) and
 * `feed` all query it.
 */

import { Global, Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';

import { OpenSearchHealthIndicator } from './opensearch.health.js';
import { OpenSearchService } from './opensearch.service.js';

@Global()
@Module({
  imports: [TerminusModule],
  providers: [OpenSearchService, OpenSearchHealthIndicator],
  exports: [OpenSearchService, OpenSearchHealthIndicator],
})
export class OpenSearchModule {}
