/**
 * `pnpm --filter api identity:names-revealing-passwords [--clear]`, or in an
 * `api-core` pod:
 *
 *   node dist/modules/identity/scripts/names-revealing-passwords.js [--clear]
 *
 * Lists the accounts whose display name is their password, by id only
 * (`names-revealing-passwords.lib.ts` says how). `--clear` empties those names.
 * Boots `api-core`'s root in script mode like `bootstrap-super-admin.ts`, so no
 * worker takes a job while it runs.
 */
import 'reflect-metadata';
// First, before anything that can load `QueueModule` (TASK-108o).
import '../../../infra/script-mode/enter-script-mode.js';

import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';

import { AppModule } from '../../../app.module.js';
import { PasswordHasher } from '../crypto/password-hasher.js';
import {
  findNamesRevealingPasswords,
  parseNamesArgs,
  type NameRow,
} from './names-revealing-passwords.lib.js';

const NAME = 'identity:names-revealing-passwords';

const args = parseNamesArgs(process.argv.slice(2));
const context = await NestFactory.createApplicationContext(AppModule, {
  logger: ['warn', 'error'],
});

try {
  const dataSource = context.get(DataSource, { strict: false });
  const passwords = context.get(PasswordHasher, { strict: false });

  const rows: NameRow[] = await dataSource.query(
    `SELECT u.id AS "userId", u.display_name AS "userName",
            p.display_name AS "profileName", c.password_hash AS "passwordHash"
       FROM users u
       JOIN user_credentials c ON c.user_id = u.id
       LEFT JOIN profiles p ON p.user_id = u.id
      WHERE u.display_name IS NOT NULL OR p.display_name IS NOT NULL`,
  );
  const matches = await findNamesRevealingPasswords(rows, (hash, candidate) =>
    passwords.verify(hash, candidate),
  );

  console.log(
    `${NAME}: checked ${String(rows.length)} account(s), ${String(matches.length)} match`,
  );
  for (const match of matches) {
    console.log(
      `${NAME}: ${match.userId} users=${String(match.inUsers)} profiles=${String(match.inProfiles)}`,
    );
  }

  if (args.clear && matches.length > 0) {
    const inUsers = matches.filter((match) => match.inUsers).map((match) => match.userId);
    const inProfiles = matches.filter((match) => match.inProfiles).map((match) => match.userId);
    await dataSource.transaction(async (manager) => {
      if (inUsers.length > 0) {
        await manager.query(`UPDATE users SET display_name = NULL WHERE id = ANY($1::uuid[])`, [
          inUsers,
        ]);
      }
      if (inProfiles.length > 0) {
        await manager.query(
          `UPDATE profiles SET display_name = NULL WHERE user_id = ANY($1::uuid[])`,
          [inProfiles],
        );
      }
    });
    console.log(
      `${NAME}: cleared ${String(inUsers.length)} users name(s), ${String(inProfiles.length)} profiles name(s)`,
    );
  }
} catch (error) {
  console.error(`${NAME}: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await context.close();
}
