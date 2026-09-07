/**
 * The `DataSource` the TypeORM CLI reads for `migration:generate` / `migration:create`.
 *
 * Only those two commands use this file; `migration:run` and `migration:revert`
 * go through `scripts/migrate.ts` and `scripts/revert.ts` instead, because the
 * CLI has no way to run the remote-target guard before connecting and this file
 * is imported by the CLI *after* it has already decided what to do.
 *
 * Generation still needs the guard — it connects to read the current schema —
 * so `createStandaloneDataSource` applies it here too.
 */

import { createStandaloneDataSource } from './scripts/standalone-data-source.js';

export default createStandaloneDataSource();
