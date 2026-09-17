/* oxlint-disable no-await-in-loop -- batches are sequential on purpose: one
   connection writes them, as in `seed-load-fixture.ts`. */
/**
 * `pnpm --filter api db:seed:rps-burst` — the fixture for PDD §18's "notification
 * burst on cycle open" (P60 · TASK-060, `RPS-4`).
 *
 * ## What a burst needs
 *
 * N games in `Created`, each between two **real accounts**, so that when
 * `apps/api/test/load/rps-cycle-burst.k6.js` opens all N first windows at once
 * every trigger resolves a real address, renders real copy and reaches a real
 * mail sink (Mailpit locally). Accounts with no row would measure refusals
 * (`no_address`), which is a cheaper path than the one production takes.
 *
 * `Created`, not `InProgress`: since P60 an accepted challenge opens cycle 1
 * itself (PRD §12 q341), and there is no HTTP route that creates a game until
 * P61. The room's `POST /internal/game/rooms/:gameId/start` still opens the first
 * window of a `Created` game — the path a game created before P60 takes — and it
 * is the same `openNextCycle` accepting runs: the close job, the Redis mirror,
 * four reminder jobs and a `new.rps_cycle_opened` trigger per player.
 *
 * ## Addresses, encrypted the way identity does
 *
 * `users.email_encrypted` is AES-256-GCM under a subkey of the mounted PII key,
 * and `email_index` a keyed blind index. The fixture builds `KeyMaterial`,
 * `PiiCipher` and `BlindIndex` from the same environment `api-core` reads, so
 * the dispatcher opens these rows exactly as it opens a signed-up user's. The
 * domain is `load.jeiger.test` — `.test` is reserved (RFC 2606) and can never
 * route to a real mailbox.
 *
 * No phone numbers: locally SMS is a console sink, and 2 × N lines of stdout
 * measure the terminal. The SMS rows log `no_address`, which the results say.
 *
 * ## Deterministic, idempotent, removable
 *
 * Ids derive from the index (`f0000004-…` users, `f0000005-…` games,
 * `f0000006-…` event ids), a rerun resets the games to `Created` and deletes
 * their cycles, and `CLEAN=1` removes exactly what it wrote. It refuses a
 * non-local database through the guard `db:migrate` shares.
 *
 * ## Usage
 *
 *   pnpm --filter api build
 *   GAMES=500 pnpm --filter api db:seed:rps-burst
 *   CLEAN=1 pnpm --filter api db:seed:rps-burst
 */

import { writeFileSync } from 'node:fs';
import type { DataSource, EntityManager } from 'typeorm';

import type { EnvService } from '../../../env/env.service.js';
import { BlindIndex } from '../../../modules/identity/crypto/blind-index.js';
import { KeyMaterial } from '../../../modules/identity/crypto/key-material.js';
import { PiiCipher } from '../../../modules/identity/crypto/pii-cipher.js';
import { runDatabaseCli } from './run-cli.js';

const GAMES = Number(process.env['GAMES'] ?? 500);
const CLEAN = process.env['CLEAN'] === '1';
/** Where the k6 script reads the game ids from. */
const IDS_FILE = process.env['IDS_FILE'] ?? 'test/load/rps-burst-games.json';

const id = (kind: 4 | 5 | 6, index: number): string =>
  `f000000${String(kind)}-0000-4000-8000-${String(index).padStart(12, '0')}`;

/** The environment as `KeyMaterial` asks for it, without booting Nest. */
const env = {
  get: (key: string) => {
    const value = process.env[key];
    if (value === undefined || value === '') throw new Error(`${key} is not set`);
    return value;
  },
  optional: (key: string) => process.env[key],
} as unknown as EnvService;

const clean = async (manager: EntityManager): Promise<void> => {
  const games = Array.from({ length: GAMES }, (_, index) => id(5, index));
  const users = Array.from({ length: GAMES * 2 }, (_, index) => id(4, index));
  await manager.query(`DELETE FROM rps_games WHERE id = ANY($1::uuid[])`, [games]);
  await manager.query(`DELETE FROM inbox_items WHERE user_id = ANY($1::uuid[])`, [users]);
  await manager.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [users]);
};

const seed = async (manager: EntityManager): Promise<void> => {
  const keys = new KeyMaterial(env);
  await keys.onModuleInit();
  const cipher = new PiiCipher(keys);
  const blindIndex = new BlindIndex(keys);

  const BATCH = 250;
  for (let start = 0; start < GAMES * 2; start += BATCH) {
    const end = Math.min(start + BATCH, GAMES * 2);
    const values: unknown[] = [];
    const rows: string[] = [];
    for (let index = start; index < end; index += 1) {
      const email = `rps-burst-${String(index)}@load.jeiger.test`;
      const v = values.length;
      rows.push(
        `($${String(v + 1)}, $${String(v + 2)}, $${String(v + 3)}, now(), 'active', 'consumer', $${String(v + 4)}, 'en')`,
      );
      values.push(
        id(4, index),
        cipher.encrypt('users.email', email),
        blindIndex.forEmail(email),
        `Burst Player ${String(index)}`,
      );
    }
    await manager.query(
      `INSERT INTO users (id, email_encrypted, email_index, email_verified_at, status, user_type,
                          display_name, locale)
       VALUES ${rows.join(', ')}
       ON CONFLICT (id) DO NOTHING`,
      values,
    );
  }

  for (let start = 0; start < GAMES; start += BATCH) {
    const end = Math.min(start + BATCH, GAMES);
    const values: unknown[] = [];
    const rows: string[] = [];
    for (let index = start; index < end; index += 1) {
      const v = values.length;
      rows.push(
        `($${String(v + 1)}, $${String(v + 2)}, $${String(v + 3)}, $${String(v + 4)}, 3, 30)`,
      );
      values.push(id(5, index), id(6, index), id(4, index * 2), id(4, index * 2 + 1));
    }
    await manager.query(
      `INSERT INTO rps_games (id, event_id, challenger_id, challengee_id, best_of, cycle_minutes)
       VALUES ${rows.join(', ')}
       ON CONFLICT (id) DO NOTHING`,
      values,
    );
  }

  // A rerun starts from the same place: every game back to `Created`, no windows.
  const games = Array.from({ length: GAMES }, (_, index) => id(5, index));
  await manager.query(`DELETE FROM rps_cycles WHERE game_id = ANY($1::uuid[])`, [games]);
  await manager.query(
    `UPDATE rps_games
        SET state = 'Created', current_cycle = 0, log_seq = 0, started_at = NULL,
            score_json = '{"challenger": 0, "challengee": 0}'::jsonb, winner_id = NULL,
            forfeited_by = NULL, decided_at = NULL, fallback_reason = NULL, fallback_at = NULL
      WHERE id = ANY($1::uuid[])`,
    [games],
  );

  writeFileSync(IDS_FILE, `${JSON.stringify(games)}\n`);
};

await runDatabaseCli('db:seed:rps-burst', async (dataSource: DataSource) => {
  await dataSource.transaction(async (manager) => {
    if (CLEAN) {
      await clean(manager);
      console.log(`removed the RPS burst fixture (${String(GAMES)} games)`);
      return;
    }
    await seed(manager);
    console.log(
      `RPS burst fixture: ${String(GAMES)} Created games, ${String(GAMES * 2)} accounts; ids in ${IDS_FILE}`,
    );
  });
});
