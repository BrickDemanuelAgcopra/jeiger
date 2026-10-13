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
 * ## Why it builds `IndexerModule` rather than an OpenSearch client
 *
 * The mapping is not static. `buildIndexTemplate` reads `search.synonyms` and
 * `search.vector`, which are `config` rows — the reason
 * `infra/opensearch/index-template.runner.ts` left `INDEX_TEMPLATES` empty and
 * `modules/search` owns the definitions instead. So this needs `ConfigStore`,
 * and therefore PostgreSQL, and therefore the same module graph the indexer
 * runs. `search:reindex` makes the same argument: a CLI with its own dependency
 * list is a second implementation that drifts.
 *
 * It is consequently ordered **after** `db:migrate`: `ConfigStore` reads a table
 * the relational migrations create.
 *
 * ## `ensureIndexes()` is called explicitly, even though boot already calls it
 *
 * `SearchIndexService.onApplicationBootstrap` runs the same method and *logs*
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
import { IndexerModule } from '../../../indexer.module.js';
import { SearchIndexService } from '../index/search-index.service.js';

const context = await NestFactory.createApplicationContext(IndexerModule, {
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
