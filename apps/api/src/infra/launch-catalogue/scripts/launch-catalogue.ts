/**
 * `pnpm --filter api launch:catalogue <seed|close> …` — the launch catalogue.
 *
 * TASK-117a · `HOME-1`, `BIZ-1` · owner's decisions 2026-10-17/18.
 *
 *   launch:catalogue:check --photos <dir>          (scripts/check-launch-photos.ts)
 *   launch:catalogue seed  --photos <dir> --actor <operator email> --confirm
 *   launch:catalogue close --on <YYYY-MM-DD> --actor <operator email> --confirm
 *
 * `launch:catalogue:check` reads the photos folder and touches no database, so it
 * runs on any machine. `seed` checks the photos again, refuses on any problem, then writes the
 * catalogue through the modules' own services (`LaunchCatalogueRunner`). `close`
 * gives every listing an approved permanent closure and discontinues its
 * products, exactly as for a business that stopped trading. Both are re-runnable.
 *
 * ## Production
 *
 * Unlike `db:seed:staging`, this one is meant for production, so it has no
 * environment guard: `--confirm` is the deliberate act, and without it a run
 * prints what it would do and writes nothing. Run it as a prod operator with the
 * api-core image's environment, after `db:migrate` and `db:seed`.
 *
 * ## Script mode
 *
 * It builds `AppModule` in script mode (`infra/script-mode`, PRD §12 q1215): no
 * BullMQ worker, no job schedule, no event-stream consumer group. Events are
 * still published, so the live indexer indexes what this writes.
 */

import 'reflect-metadata';
// First, before anything that can load `QueueModule` (TASK-108o).
import '../../script-mode/enter-script-mode.js';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../../../app.module.js';
import { HoursService } from '../../../modules/business/hours/hours.service.js';
import { BusinessService } from '../../../modules/business/listing/business.service.js';
import { ProductService } from '../../../modules/business/products/product.service.js';
import { RbacService } from '../../../modules/config/rbac/rbac.service.js';
import {
  MEDIA_LOOKUP,
  type MediaLookupPort,
} from '../../../modules/content/media/media-lookup.port.js';
import { MediaService } from '../../../modules/content/media/media.service.js';
import { LocationService } from '../../../modules/geo/locations/location.service.js';
import { UserStore } from '../../../modules/identity/user-store.service.js';
import { SuppressionService } from '../../../modules/notification/suppression.service.js';
import { CategoryService } from '../../../modules/taxonomy/categories/category.service.js';
import { launchMerchantsNamed } from '../launch-catalogue.data.js';
import { checkPhotos, expectedPhotos } from '../launch-catalogue.photos.js';
import { LaunchCatalogueRefusedError, LaunchCatalogueRunner } from '../launch-catalogue.runner.js';

const [command, ...rest] = process.argv.slice(2);

function option(name: string): string | undefined {
  const index = rest.indexOf(`--${name}`);
  return index === -1 ? undefined : rest[index + 1];
}

function required(name: string): string {
  const value = option(name);
  if (value === undefined || value.startsWith('--')) {
    console.error(`launch:catalogue ${String(command)}: --${name} is required.`);
    process.exit(1);
  }
  return value;
}

const CONFIRMED = rest.includes('--confirm');

// TASK-249: `--only <slug,slug>` seeds a batch of merchants (see `launchMerchantsNamed`).
let merchants: ReturnType<typeof launchMerchantsNamed>;
try {
  merchants = launchMerchantsNamed(option('only'));
} catch (error) {
  console.error(`launch:catalogue: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

async function check(folder: string): Promise<Awaited<ReturnType<typeof checkPhotos>>> {
  const result = await checkPhotos(folder, merchants);
  console.log(
    `launch:catalogue: ${String(result.found.length)} of ${String(expectedPhotos(merchants).length)} photos ready in ${folder}`,
  );
  for (const note of result.notes) console.log(`  note: ${note}`);
  for (const problem of result.problems) console.error(`  PROBLEM: ${problem}`);
  return result;
}

if (command !== 'seed' && command !== 'close') {
  console.error('usage: launch:catalogue <seed|close> (see the header of this script)');
  process.exit(1);
}

const actor = required('actor');
const photos = command === 'seed' ? await check(required('photos')) : null;
if (photos !== null && photos.problems.length > 0) {
  console.error('launch:catalogue seed refused: fix the photos above; nothing was written.');
  process.exit(1);
}
const closesOn = command === 'close' ? required('on') : '';

if (!CONFIRMED) {
  const verb = command === 'seed' ? 'create or complete' : `close from ${closesOn}`;
  console.log(
    `launch:catalogue ${command}: would ${verb} ${String(merchants.length)} merchants as ${actor}. ` +
      'Nothing was written; add --confirm to run it.',
  );
  process.exit(0);
}

const context = await NestFactory.createApplicationContext(AppModule, {
  logger: ['warn', 'error'],
});

try {
  const runner = new LaunchCatalogueRunner(
    {
      locations: context.get(LocationService, { strict: false }),
      categories: context.get(CategoryService, { strict: false }),
      users: context.get(UserStore, { strict: false }),
      suppression: context.get(SuppressionService, { strict: false }),
      rbac: context.get(RbacService, { strict: false }),
      businesses: context.get(BusinessService, { strict: false }),
      hours: context.get(HoursService, { strict: false }),
      products: context.get(ProductService, { strict: false }),
      media: context.get(MediaService, { strict: false }),
      mediaLookup: context.get<symbol, MediaLookupPort>(MEDIA_LOOKUP, { strict: false }),
    },
    (line) => {
      console.log(`  ${line}`);
    },
  );

  if (command === 'seed') {
    const unpublished = await runner.seed(photos?.found ?? [], actor, merchants);
    for (const path of unpublished) {
      console.error(`  NOT PUBLISHED by moderation (its product stays inactive): ${path}`);
    }
    console.log(
      `launch:catalogue seed: done${unpublished.length === 0 ? '' : `, ${String(unpublished.length)} photo(s) held by moderation`}.`,
    );
  } else {
    await runner.close(closesOn, actor);
    console.log('launch:catalogue close: done.');
  }
} catch (error) {
  if (error instanceof LaunchCatalogueRefusedError) {
    console.error(`launch:catalogue ${command} refused: ${error.message}`);
  } else {
    console.error(
      `launch:catalogue ${command} failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
    console.error('Every step is re-runnable: fix the cause and run it again.');
  }
  process.exitCode = 1;
} finally {
  await context.close();
}
