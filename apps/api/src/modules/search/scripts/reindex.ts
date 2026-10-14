/**
 * `pnpm --filter api search:reindex [index …]` — rebuild the search indexes
 * from the transactional stores (PDD §11).
 *
 * Two ways to trigger a rebuild exist and they are not redundant.
 * `/admin/search/reindex` **enqueues** one, which is right for an administrator
 * who wants it done and audited; this runs it **in this process**, which is
 * what an operator needs when the queue is the thing that is broken, when the
 * indexer pods will not start, or during a deploy that has to leave a correct
 * index behind before traffic arrives.
 *
 * It builds `IndexerModule`, so it is the same graph, the same document sources
 * and the same code the worker runs — and it therefore validates the same
 * environment contract. A CLI with its own hand-rolled dependency list would be
 * a second implementation that drifts.
 *
 * It builds it in **script mode** (`infra/script-mode`, PRD §12 q1215): no
 * `IndexerProcessor` worker, no upserted schedule and no CDC consumer group, so
 * a rebuild run beside the indexer pods takes none of their queue or stream
 * work. Without it, it took due `indexer` jobs for as long as it ran.
 *
 * Safe at any time. A run upserts every document and deletes only what it did
 * not write and that predates it, so the index stays serving throughout and a
 * concurrent change-data-capture write survives. Running it twice leaves the
 * identical set of documents, which is the acceptance criterion the integration
 * suite asserts.
 *
 * Exits non-zero on failure, so a deploy step or a CI job fails rather than
 * reporting a rebuild that did not happen.
 */

import 'reflect-metadata';
// First, before anything that can load `QueueModule` (TASK-108o).
import '../../../infra/script-mode/enter-script-mode.js';

import { NestFactory } from '@nestjs/core';
import { SEARCH_ENTITY_TYPES, type SearchEntityType } from '@jeiger/contracts';

import { IndexerModule } from '../../../indexer.module.js';
import { ReindexService } from '../reindex/reindex.service.js';

/** `search:reindex business product` → those two; no arguments → all of them. */
function requestedIndexes(argv: readonly string[]): SearchEntityType[] | undefined {
  const named = argv.filter((argument) => !argument.startsWith('-'));
  if (named.length === 0) return undefined;

  const unknown = named.filter(
    (name) => !(SEARCH_ENTITY_TYPES as readonly string[]).includes(name),
  );
  if (unknown.length > 0) {
    throw new Error(
      `search:reindex: unknown index ${unknown.join(', ')}. ` +
        `Choose from ${SEARCH_ENTITY_TYPES.join(', ')}.`,
    );
  }
  return named as SearchEntityType[];
}

const context = await NestFactory.createApplicationContext(IndexerModule, {
  // The rebuild's own log lines are the output; Nest's boot chatter is not.
  logger: ['warn', 'error'],
});

try {
  const indexes = requestedIndexes(process.argv.slice(2));
  const outcomes = await context.get(ReindexService).reindexAll(indexes);

  for (const outcome of outcomes) {
    if (outcome.skipped === 'disabled') {
      console.log(`search:reindex: ${outcome.index} skipped — disabled in search.index_rules.`);
      continue;
    }
    if (outcome.skipped === 'no_source') {
      // Expected for `group`, `event` and `people` until P42, P43 and P65
      // register their document sources. Said out loud so an *unexpected* one
      // — a module missing from `IndexerModule` — is visible rather than silent.
      console.log(`search:reindex: ${outcome.index} skipped — no document source in this build.`);
      continue;
    }
    console.log(
      `search:reindex: ${outcome.index} — ${outcome.indexed} written, ` +
        `${outcome.removed} removed, ${outcome.swept} swept (run ${outcome.runId}).`,
    );
  }
} catch (error) {
  console.error(`search:reindex failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await context.close();
}
