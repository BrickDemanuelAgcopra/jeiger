/**
 * `pnpm --filter api media:storage-diet [--confirm]` — TASK-117f's backfill.
 *
 * Drops the raw uploads of items that already have a derived variant, and —
 * once `media.publish_moves_variants` is on — the private copy of every
 * published variant (`MediaStorageDiet`). Without
 * `--confirm` it reports what it would remove and writes nothing; with it, it
 * removes them and reports what it did. Re-runnable: a second run reports
 * nothing to do.
 *
 * Run it after the release that ships TASK-117f, while nobody is moderating,
 * and before the launch catalogue (`docs/launch-catalogue/RUNBOOK.md`), as a
 * prod operator with the api-core image's environment.
 *
 * It builds `AppModule` in script mode (`infra/script-mode`, PRD §12 q1215):
 * no BullMQ worker, no job schedule, no event-stream consumer group.
 */

import 'reflect-metadata';
// First, before anything that can load `QueueModule` (TASK-108o).
import '../../../../infra/script-mode/enter-script-mode.js';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../../../../app.module.js';
import { StorageService } from '../../../../infra/storage/storage.service.js';
import { ConfigStore } from '../../../config/config-store.service.js';
import { MediaStore } from '../media.store.js';
import { MediaStorageDiet } from '../storage-diet.js';

const write = process.argv.slice(2).includes('--confirm');

function mb(bytes: number): string {
  return (bytes / 1_048_576).toFixed(1);
}

const context = await NestFactory.createApplicationContext(AppModule, {
  logger: ['warn', 'error'],
});

try {
  const movesVariants = await context
    .get(ConfigStore, { strict: false })
    .get('media.publish_moves_variants');
  const report = await new MediaStorageDiet({
    store: context.get(MediaStore, { strict: false }),
    storage: context.get(StorageService, { strict: false }),
  }).run({ write, movesVariants });

  const verb = write ? 'removed' : 'would remove';
  console.log(`media:storage-diet: ${String(report.rows)} rows swept.`);
  console.log(
    `  ${verb} ${String(report.originalsRemoved)} uploads (${mb(report.originalBytes)} MB), repointed ${String(report.repointed)} rows`,
  );
  console.log(
    `  ${verb} ${String(report.duplicatesRemoved)} second copies (${mb(report.duplicateBytes)} MB), restored ${String(report.restored)} variants`,
  );
  if (report.keptForRollback > 0) {
    console.log(
      `  kept ${String(report.keptForRollback)} private copies of published variants: media.publish_moves_variants is off (RUNBOOK.md)`,
    );
  }
  for (const key of report.missing) console.error(`  MISSING in both buckets: ${key}`);
  for (const id of report.skipped) console.error(`  SKIPPED (changed during the sweep): ${id}`);
  if (!write) console.log('Nothing was written; add --confirm to run it.');
} catch (error) {
  console.error(
    `media:storage-diet failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  );
  console.error('It is re-runnable: fix the cause and run it again.');
  process.exitCode = 1;
} finally {
  await context.close();
}
