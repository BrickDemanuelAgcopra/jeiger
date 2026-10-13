/**
 * `pnpm --filter api db:migrate:search` — put the OpenSearch index templates
 * and create any index that is missing (PDD §11, PDD §16 "pre-deploy jobs").
 *
 * The third of the three migration steps `infra/helm/jeiger`'s pre-install hook
 * runs, after `db:migrate` and `db:migrate:cql`. It exists because a template
 * that is applied *at boot* is applied by whichever pod happens to start first,
 * and everything racing it loses: an index created a second earlier inherits no
 * mapping at all, `dynamic: 'strict'` never takes effect on it, and the first
 * document with an unexpected field is accepted rather than rejected. That is a
 * search index which is quietly wrong until somebody notices a filter returning
 * nothing.
 *
 * ## Why it builds a Nest graph rather than an OpenSearch client
 *
 * The mapping is not static. `buildIndexTemplate` reads `search.synonyms` and
 * `search.vector`, which are `config` rows — the reason
 * `infra/opensearch/index-template.runner.ts` left `INDEX_TEMPLATES` empty and
 * `modules/search` owns the definitions instead. So this needs `ConfigStore`,
 * and therefore PostgreSQL, and the real `SearchIndexService` — a template
 * built by a second implementation would drift from the one the indexer writes
 * through.
 *
 * **`EnsureIndexesModule`, not `IndexerModule` (TASK-108j).** It booted the
 * whole indexer until v0.6.0-rc.4's pre-run: that root carries the indexer
 * queue's processor and schedules, so a migration hook upserted the schedules
 * and took a due `search.related-queries` job, which it dead-lettered as the
 * context closed. The graph here has no queue, no worker and no consumer;
 * `ensure-indexes.module.ts` says what is in it and why.
 *
 * It is consequently ordered **after** `db:migrate`: `ConfigStore` reads a table
 * the relational migrations create.
 *
 * ## The one caller that puts templates (TASK-108n)
 *
 * `ensureIndexes()` puts the templates and then creates what is missing. It
 * runs here, as the API's OpenSearch user, because the indexer's user is
 * refused `indices:admin/index_template/put`; the boot hook and the reindex job
 * only `createMissing`. A changed `search.synonyms` or `search.vector` reaches
 * the stored templates at the next release (PRD §12 q1216).
 *
 * `SearchIndexService.onApplicationBootstrap` runs `createMissing` and *logs*
 * a failure rather than throwing, because readiness is what gates traffic and a
 * search cluster that is briefly away must not stop an API pod from starting.
 * A migration step has the opposite obligation: it has to fail the deploy. So
 * the call here is what decides the exit code, and the boot hook's swallowed
 * attempt is just a harmless idempotent repeat.
 *
 * Safe to run at any time and safe to run twice: `putIndexTemplate` overwrites,
 * and an index that exists is left alone.
 */

import 'reflect-metadata';

import { NestFactory } from '@nestjs/core';

import { describeOpenSearchError } from '../../../infra/opensearch/describe-error.js';
import { SearchIndexService } from '../index/search-index.service.js';
import { EnsureIndexesModule } from './ensure-indexes.module.js';

const context = await NestFactory.createApplicationContext(EnsureIndexesModule, {
  // This script's own lines are the output; Nest's boot chatter is not.
  logger: ['warn', 'error'],
});

try {
  const prepared = await context.get(SearchIndexService).ensureIndexes();
  console.log(
    `db:migrate:search: ${prepared.length} index template(s) applied — ${prepared.join(', ')}.`,
  );
} catch (error) {
  // The status, method and path, not the client's message: a refused HEAD has
  // no body and its message is only "Response Error" (v0.6.0-rc.3).
  console.error(`db:migrate:search failed: ${describeOpenSearchError(error)}`);
  process.exitCode = 1;
} finally {
  await context.close();
}
