/**
 * `pnpm --filter api identity:bootstrap-super-admin --email <address> --note "<why>"`,
 * or in an `api-core` pod (it holds the PII key and a role that writes):
 *
 *   node dist/modules/identity/scripts/bootstrap-super-admin.js --email … --note …
 *
 * Grants the first Super Admin once (`bootstrap-super-admin.lib.ts` says how and
 * why; prod operator ruling R2, 2026-10-17). It boots `api-core`'s own root in
 * script mode (TASK-108o), so no worker takes a job and no schedule is written
 * while it runs, and it imports nothing from the staging seed.
 */
import 'reflect-metadata';
// First, before anything that can load `QueueModule` (TASK-108o).
import '../../../infra/script-mode/enter-script-mode.js';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../../../app.module.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { UserStore } from '../user-store.service.js';
import { bootstrap, parseBootstrapArgs } from './bootstrap-super-admin.lib.js';

const args = parseBootstrapArgs(process.argv.slice(2));
const context = await NestFactory.createApplicationContext(AppModule, {
  logger: ['warn', 'error'],
});

try {
  const users = context.get(UserStore, { strict: false });
  const rbac = context.get(RbacService, { strict: false });
  const line = await bootstrap(
    {
      accountIdByEmail: async (email) => (await users.findByEmail(email))?.id ?? null,
      bootstrapSuperAdmin: async (userId, note) => rbac.bootstrapSuperAdmin(userId, note),
    },
    args,
  );
  console.log(`identity:bootstrap-super-admin: ${line}`);
} catch (error) {
  console.error(
    `identity:bootstrap-super-admin: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
} finally {
  await context.close();
}
