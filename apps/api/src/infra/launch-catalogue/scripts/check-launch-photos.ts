/**
 * `pnpm --filter api launch:catalogue:check --photos <dir>` — are the photos ready?
 *
 * TASK-117a. Reads the folder and nothing else: no database, no server
 * environment, so it runs on the machine the photos were generated on. Its own
 * entry point because importing `AppModule` validates the whole server
 * environment before a line of `launch-catalogue.ts` runs.
 *
 * Exit 0 when all 48 are present and within the upload limits; `seed` runs the
 * same check first and refuses on any problem.
 */

import { launchMerchantsNamed } from '../launch-catalogue.data.js';
import { checkPhotos, expectedPhotos } from '../launch-catalogue.photos.js';

const args = process.argv.slice(2);
const index = args.indexOf('--photos');
const folder = index === -1 ? undefined : args[index + 1];
if (folder === undefined) {
  console.error('usage: launch:catalogue:check --photos <dir>');
  process.exit(1);
}

const onlyAt = args.indexOf('--only');
const merchants = launchMerchantsNamed(onlyAt === -1 ? undefined : args[onlyAt + 1]);
const result = await checkPhotos(folder, merchants);
console.log(
  `launch:catalogue:check: ${String(result.found.length)} of ${String(expectedPhotos(merchants).length)} photos ready in ${folder}`,
);
for (const note of result.notes) console.log(`  note: ${note}`);
for (const problem of result.problems) console.error(`  PROBLEM: ${problem}`);
process.exit(result.problems.length === 0 ? 0 : 1);
