/**
 * `PROF-6` against a real PostgreSQL (P87d · TASK-087d).
 *
 * Four things a fake cannot prove, and each of them is a claim the service
 * makes in its own header:
 *
 * 1. **The migration's CHECKs.** A constraint either refuses or it does not,
 *    and only PostgreSQL can say — so each one is exercised by constructing
 *    the state it is meant to refuse (P57's rule) rather than by hoping the
 *    seeded rows happen to be in it.
 * 2. **The store's three conditional writes**, which are the whole of "read
 *    never spends", "single-use" and "revoking twice is harmless".
 * 3. **Two people answering one link.** The assertion is the invariant — one
 *    accepted row, one winner — rather than a claim about the scheduler, which
 *    `Promise.all` cannot make (P57).
 * 4. **`AUTH-6` in all three roles**, including that a spent link is *deleted*
 *    rather than detached: nulling `accepted_by` would null `accepted_at` with
 *    it, through the pair CHECK, and a copy of the message would start working
 *    again (P87c's lesson).
 *
 * The schema is built once and the rows are truncated between tests, the
 * arrangement `profile.integration.test.ts` explains.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreatePhoneOauthAndProfiles1789000400000 } from '../../src/migrations/1789000400000-CreatePhoneOauthAndProfiles.js';
import { CreateProfileRecommendations1789007600000 } from '../../src/migrations/1789007600000-CreateProfileRecommendations.js';
import { ProfileRecommendationStore } from '../../src/modules/profile/recommend/profile-recommendation.store.js';
import {
  hashRecommendationToken,
  mintRecommendationToken,
} from '../../src/modules/profile/recommend/recommendation.token.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ALICE = 'aaaaaaaa-0000-4000-8000-00000000001a';
const BOB = 'aaaaaaaa-0000-4000-8000-00000000001b';
const CARA = 'aaaaaaaa-0000-4000-8000-00000000001c';
const DAN = 'aaaaaaaa-0000-4000-8000-00000000001d';
const EVERYONE = [ALICE, BOB, CARA, DAN];

// Anchored to the real clock: `profile_recommendations_expiry_check` compares
// `expires_at` with the row's `created_at DEFAULT now()`, so fixed dates went
// red the day `LATER` passed (2026-10-01, found at TASK-106c).
const NOW = new Date(Math.floor(Date.now() / 1_000) * 1_000 + 86_400_000);
const LATER = new Date(NOW.getTime() + 7 * 86_400_000);

describe('PROF-6 · recommend a profile', () => {
  let dataSource: DataSource;
  let store: ProfileRecommendationStore;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
  }, 60_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeAll(async () => {
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateIdentityTables1789000300000().up(runner);
      await new CreatePhoneOauthAndProfiles1789000400000().up(runner);
      await new CreateProfileRecommendations1789007600000().up(runner);
    } finally {
      await runner.release();
    }
    store = new ProfileRecommendationStore(dataSource);
  }, 120_000);

  beforeEach(async () => {
    await dataSource.query('TRUNCATE profile_recommendations');
    await dataSource.query('DELETE FROM users');
    await Promise.all(
      EVERYONE.map(async (id) =>
        dataSource.query(
          `INSERT INTO users (id, status, email_index, email_encrypted)
           VALUES ($1, 'active', $2, '\\x00'::bytea)`,
          [id, id.replaceAll('-', '').padEnd(64, '0')],
        ),
      ),
    );
  });

  /** A live link from Alice recommending Bob. */
  const link = async (
    sender = ALICE,
    subject = BOB,
    expiresAt = LATER,
  ): Promise<{ id: string; token: string }> => {
    const minted = mintRecommendationToken();
    const row = await store.insert({
      subjectUserId: subject,
      senderUserId: sender,
      tokenHash: minted.hash,
      expiresAt,
    });
    return { id: row.id, token: minted.token };
  };

  const insertRaw = async (columns: string, values: string): Promise<void> => {
    await dataSource.query(`INSERT INTO profile_recommendations (${columns}) VALUES (${values})`);
  };

  describe('the migration’s own rules', () => {
    it('stores a SHA-256 and refuses anything else in the column', async () => {
      const { token } = await link();
      const [row] = await dataSource.query<{ token_hash: string }[]>(
        'SELECT token_hash FROM profile_recommendations',
      );
      expect(row?.token_hash).toBe(hashRecommendationToken(token));
      expect(row?.token_hash).toMatch(/^[0-9a-f]{64}$/u);
      // And the plaintext is nowhere in the table.
      const [count] = await dataSource.query<{ n: string }[]>(
        `SELECT count(*)::text AS n FROM profile_recommendations WHERE token_hash = $1`,
        [token],
      );
      expect(count?.n).toBe('0');

      await expect(
        insertRaw(
          'subject_user_id, sender_user_id, token_hash, expires_at',
          `'${BOB}', '${ALICE}', 'not-a-hash', now() + interval '1 day'`,
        ),
      ).rejects.toThrow(/token_hash_check/u);
    });

    it('refuses a second row with the same hash', async () => {
      const minted = mintRecommendationToken();
      await store.insert({
        subjectUserId: BOB,
        senderUserId: ALICE,
        tokenHash: minted.hash,
        expiresAt: LATER,
      });
      await expect(
        store.insert({
          subjectUserId: CARA,
          senderUserId: DAN,
          tokenHash: minted.hash,
          expiresAt: LATER,
        }),
      ).rejects.toThrow(/token_key/u);
    });

    it('refuses a half-accepted row — the pair is what makes a retry answerable', async () => {
      await expect(
        insertRaw(
          'subject_user_id, sender_user_id, token_hash, expires_at, accepted_at',
          `'${BOB}', '${ALICE}', '${'a'.repeat(64)}', now() + interval '1 day', now()`,
        ),
      ).rejects.toThrow(/accepted_check/u);
      await expect(
        insertRaw(
          'subject_user_id, sender_user_id, token_hash, expires_at, accepted_by',
          `'${BOB}', '${ALICE}', '${'b'.repeat(64)}', now() + interval '1 day', '${CARA}'`,
        ),
      ).rejects.toThrow(/accepted_check/u);
    });

    it('refuses a row that is both accepted and revoked', async () => {
      await expect(
        insertRaw(
          'subject_user_id, sender_user_id, token_hash, expires_at, accepted_at, accepted_by, revoked_at',
          `'${BOB}', '${ALICE}', '${'c'.repeat(64)}', now() + interval '1 day', now(), '${CARA}', now()`,
        ),
      ).rejects.toThrow(/outcome_check/u);
    });

    it('refuses a link accepted by the sender or by the person it is about', async () => {
      await Promise.all(
        [ALICE, BOB].map(async (who, index) =>
          expect(
            insertRaw(
              'subject_user_id, sender_user_id, token_hash, expires_at, accepted_at, accepted_by',
              `'${BOB}', '${ALICE}', '${String(index).repeat(64)}', now() + interval '1 day', ` +
                `now(), '${who}'`,
            ),
          ).rejects.toThrow(/not_party_check/u),
        ),
      );
    });

    it('refuses a link that expires before it was made', async () => {
      await expect(
        insertRaw(
          'subject_user_id, sender_user_id, token_hash, expires_at',
          `'${BOB}', '${ALICE}', '${'e'.repeat(64)}', now() - interval '1 day'`,
        ),
      ).rejects.toThrow(/expiry_check/u);
    });
  });

  describe('the store’s conditional writes', () => {
    it('counts only the links that are still open', async () => {
      /*
       * The clock is relative to the real one on purpose:
       * `profile_recommendations_expiry_check` refuses a row that expires
       * before `created_at DEFAULT now()`, so an already-lapsed link cannot be
       * inserted at all — it has to be made live and then looked at later.
       * That is the constraint doing its job, and it is why the two counts
       * below are at two instants rather than at one fixed one.
       */
      const soon = new Date(Date.now() + 3_600_000);
      const before = new Date(Date.now() + 60_000);
      const after = new Date(Date.now() + 2 * 3_600_000);

      await link(ALICE, BOB);
      const revoked = await link(ALICE, CARA);
      const accepted = await link(ALICE, DAN);
      await link(ALICE, BOB, soon);
      await link(CARA, BOB);

      await store.revoke(revoked.id, ALICE, NOW);
      await store.transaction(async (manager) => {
        await store.accept(manager, accepted.id, CARA, NOW);
      });

      // Two live: the revoked and the accepted are out, and Cara's is somebody
      // else's.
      expect(await store.countLive(ALICE, before)).toBe(2);
      // And one once the short-lived link has lapsed — which is what makes the
      // cap something an account gets back rather than a permanent ceiling.
      expect(await store.countLive(ALICE, after)).toBe(1);
      expect(await store.countLive(CARA, before)).toBe(1);
    });

    it('stamps the first read only, so the open rate is not a refresh count', async () => {
      const { id } = await link();
      expect(await store.markOpened(id, NOW)).toBe(true);
      expect(await store.markOpened(id, LATER)).toBe(false);

      const [row] = await dataSource.query<{ opened_at: Date }[]>(
        'SELECT opened_at FROM profile_recommendations',
      );
      expect(new Date(row?.opened_at as Date).toISOString()).toBe(NOW.toISOString());
    });

    it('accepts once, and never a revoked link', async () => {
      const { id } = await link();
      await store.transaction(async (manager) => {
        expect(await store.accept(manager, id, CARA, NOW)).toBe(true);
        expect(await store.accept(manager, id, DAN, NOW)).toBe(false);
      });

      const revoked = await link(ALICE, CARA);
      await store.revoke(revoked.id, ALICE, NOW);
      await store.transaction(async (manager) => {
        expect(await store.accept(manager, revoked.id, DAN, NOW)).toBe(false);
      });
    });

    it('revokes once, never somebody else’s, and never one already accepted', async () => {
      const { id } = await link();
      expect(await store.revoke(id, CARA, NOW)).toBe(false);
      expect(await store.revoke(id, ALICE, NOW)).toBe(true);
      expect(await store.revoke(id, ALICE, LATER)).toBe(false);

      const accepted = await link(ALICE, CARA);
      await store.transaction(async (manager) => {
        await store.accept(manager, accepted.id, DAN, NOW);
      });
      expect(await store.revoke(accepted.id, ALICE, NOW)).toBe(false);
    });

    it('recomputes the four figures from the rows', async () => {
      const opened = await link(ALICE, BOB);
      const accepted = await link(ALICE, CARA);
      const revoked = await link(ALICE, DAN);
      await link(CARA, BOB);

      await store.markOpened(opened.id, NOW);
      await store.transaction(async (manager) => {
        await store.accept(manager, accepted.id, DAN, NOW);
      });
      await store.revoke(revoked.id, ALICE, NOW);

      expect(await store.tallies(new Date('2026-01-01T00:00:00.000Z'))).toEqual({
        recommended: 4,
        opened: 1,
        accepted: 1,
        revoked: 1,
      });
      // The window is over `created_at`, so a link made after `since` is out.
      expect(await store.tallies(new Date('2099-01-01T00:00:00.000Z'))).toEqual({
        recommended: 0,
        opened: 0,
        accepted: 0,
        revoked: 0,
      });
    });
  });

  describe('two people answering one link', () => {
    it('produces exactly one accepted row, and one of them loses', async () => {
      const { token } = await link();
      const hash = hashRecommendationToken(token);

      const answer = async (who: string): Promise<boolean> =>
        store.transaction(async (manager) => {
          const row = await store.lockByHash(hash, manager);
          if (row === undefined) return false;
          if (row.acceptedAt !== null) return false;
          return store.accept(manager, row.id, who, NOW);
        });

      // `Promise.all` makes the requests concurrent, not simultaneous — so the
      // assertion is the invariant rather than which one wins (P57).
      const results = await Promise.all([answer(CARA), answer(DAN)]);
      expect(results.filter(Boolean)).toHaveLength(1);

      const [row] = await dataSource.query<{ accepted_by: string }[]>(
        'SELECT accepted_by FROM profile_recommendations WHERE accepted_at IS NOT NULL',
      );
      expect([CARA, DAN]).toContain(row?.accepted_by);
      const [count] = await dataSource.query<{ n: string }[]>(
        'SELECT count(*)::text AS n FROM profile_recommendations WHERE accepted_at IS NOT NULL',
      );
      expect(count?.n).toBe('1');
    });
  });

  describe('AUTH-6', () => {
    it('erases a person’s links in all three roles, and deletes rather than detaches', async () => {
      const sent = await link(CARA, BOB);
      const about = await link(ALICE, CARA);
      const answered = await link(ALICE, DAN);
      await store.transaction(async (manager) => {
        await store.accept(manager, answered.id, CARA, NOW);
      });
      const untouched = await link(ALICE, BOB);

      expect(await store.eraseFor(CARA)).toBe(3);

      const rows = await dataSource.query<{ id: string }[]>(
        'SELECT id FROM profile_recommendations',
      );
      expect(rows.map((row) => row.id)).toEqual([untouched.id]);
      // The spent link is gone rather than left unspent: nulling `accepted_by`
      // would null `accepted_at` through the pair CHECK, and a copy of the
      // message would start working again.
      for (const gone of [sent.id, about.id, answered.id]) {
        expect(rows.some((row) => row.id === gone)).toBe(false);
      }
    });

    it('exports the links this account sent, and no token in any form', async () => {
      const { token } = await link(ALICE, BOB);
      await link(CARA, BOB);

      const exported = await store.exportFor(ALICE);
      expect(exported).toHaveLength(1);
      expect(exported[0]).toMatchObject({ subjectUserId: BOB, acceptedAt: null });
      expect(JSON.stringify(exported)).not.toContain(token);
      expect(JSON.stringify(exported)).not.toContain(hashRecommendationToken(token));

      // A link somebody else minted about this account is a third party's act
      // they were never told about, so it is not in their export.
      expect(await store.exportFor(BOB)).toEqual([]);
    });
  });
});
