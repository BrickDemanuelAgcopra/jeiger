/**
 * Person verification, the spoof findings, Travel Mode and "ask match to
 * verify" against PostgreSQL (P70 · `VER-1`, `VER-2`, `GEO-3`; ADR-078).
 *
 * What only the database can promise, and the two races the review queue has
 * to survive with real row locks:
 *
 * - `person_verifications`' CHECKs — a photo attempt has a selfie and no
 *   session, an ID attempt the reverse; decided ⇔ `decided_at`; a rejection
 *   code only on a refusal; `revoked` ⇔ `revoked_at` — and its two indexes:
 *   **one open attempt per account and kind** (two concurrent starts end as
 *   one row) and one row per provider session.
 * - **Two reviewers deciding one attempt at once end as one decision and one
 *   `not_in_review`**; two deliveries of one provider decision apply it once.
 * - `location_spoof_findings`: one per account per day, its signals closed.
 * - `travel_cities` cascades with its location; `profile_travel` is one row
 *   per dater; `match_verification_requests` is one per match and asker and
 *   goes with the match.
 * - Erasure removes an account's attempts and findings.
 */

import { DataSource, QueryFailedError } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { DataRightsRegistry } from '../../src/infra/data-rights/data-rights.registry.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { CreateMatches1789004100000 } from '../../src/migrations/1789004100000-CreateMatches.js';
import { InstantMatchAtEvents1789007500000 } from '../../src/migrations/1789007500000-InstantMatchAtEvents.js';
import { CreatePersonVerifications1789004900000 } from '../../src/migrations/1789004900000-CreatePersonVerifications.js';
import { CreateTravelCities1789005000000 } from '../../src/migrations/1789005000000-CreateTravelCities.js';
import { CreateProfileTravel1789005100000 } from '../../src/migrations/1789005100000-CreateProfileTravel.js';
import { CreateMatchVerificationRequests1789005200000 } from '../../src/migrations/1789005200000-CreateMatchVerificationRequests.js';
import { CreateDatingVisibility1789005400000 } from '../../src/migrations/1789005400000-CreateDatingVisibility.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { PersonVerificationService } from '../../src/modules/trust/verification/person-verification.service.js';
import {
  OpenAttemptExistsError,
  PersonVerificationStore,
} from '../../src/modules/trust/verification/person-verification.store.js';
import { VerificationDataRightsContributor } from '../../src/modules/trust/verification/verification-data-rights.contributor.js';
import { VerificationRefusedError } from '../../src/modules/trust/verification/verification-errors.js';
import { FakeConfig } from '../modules/identity/support/fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 8,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ALEX = 'aaaaaaaa-0000-4000-8000-000000000001';
const SAM = 'aaaaaaaa-0000-4000-8000-000000000002';
const REVIEWER_1 = 'bbbbbbbb-0000-4000-8000-000000000001';
const REVIEWER_2 = 'bbbbbbbb-0000-4000-8000-000000000002';
const SELFIE = 'cccccccc-0000-4000-8000-000000000001';
const reason = 'Face matches the profile photos closely.';

async function sqlState(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    if (error instanceof QueryFailedError)
      return (error.driverError as { code?: string }).code ?? '';
    throw error;
  }
}

describe('P70 verification, findings and travel over PostgreSQL', () => {
  let dataSource: DataSource;
  let store: PersonVerificationStore;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    // Dropping `public` takes PostGIS with it, and `locations` needs it.
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateGeoHierarchy1789000800000().up(runner);
      await new CreateMatches1789004100000().up(runner);
      // P87c: `matches.origin` is NOT NULL with no default, and the erasure reads `event_dating_codes`.
      await new InstantMatchAtEvents1789007500000().up(runner);
      await new CreatePersonVerifications1789004900000().up(runner);
      await new CreateTravelCities1789005000000().up(runner);
      await new CreateProfileTravel1789005100000().up(runner);
      await new CreateMatchVerificationRequests1789005200000().up(runner);
      // P71: Snooze and Incognito — the engine, the match timers and the export read it.
      await new CreateDatingVisibility1789005400000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE person_verifications, location_spoof_findings, travel_cities, profile_travel, matches, locations CASCADE',
    );
    store = new PersonVerificationStore(dataSource);
  });

  const insertAttempt = (values: Record<string, unknown>) =>
    dataSource.query(
      `INSERT INTO person_verifications
         (user_id, kind, status, provider, selfie_media_id, provider_session_id,
          decided_at, rejection_code, revoked_at, document_type)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        values['userId'] ?? ALEX,
        values['kind'] ?? 'photo',
        values['status'] ?? 'review',
        values['provider'] ?? 'none',
        values['selfie'] === undefined ? SELFIE : values['selfie'],
        values['session'] ?? null,
        values['decidedAt'] ?? null,
        values['rejectionCode'] ?? null,
        values['revokedAt'] ?? null,
        values['documentType'] ?? null,
      ],
    );

  describe('person_verifications CHECKs and indexes', () => {
    it('accepts a well-formed photo and ID attempt', async () => {
      expect(await sqlState(() => insertAttempt({}))).toBe('');
      expect(
        await sqlState(() =>
          insertAttempt({
            kind: 'id',
            status: 'provider_pending',
            provider: 'veriff',
            selfie: null,
            session: 's1',
          }),
        ),
      ).toBe('');
    });

    it.each([
      ['a photo attempt with no selfie', { selfie: null }],
      ['a photo attempt with a provider session', { session: 's2' }],
      ['an ID attempt with no session', { kind: 'id', status: 'provider_pending', selfie: null }],
      ['an ID attempt with a selfie', { kind: 'id', status: 'provider_pending', session: 's3' }],
      ['a photo attempt waiting at a provider', { status: 'provider_pending' }],
      ['a decision with no decided_at', { status: 'approved' }],
      ['an open attempt with a decided_at', { decidedAt: new Date() }],
      [
        'a rejection code on an approval',
        { status: 'approved', decidedAt: new Date(), rejectionCode: 'no_face' },
      ],
      ['a revoked attempt with no revoked_at', { status: 'revoked', decidedAt: new Date() }],
      [
        'a document type outside the vocabulary',
        {
          kind: 'id',
          status: 'provider_pending',
          selfie: null,
          session: 's4',
          documentType: 'VISA',
        },
      ],
    ])('refuses %s', async (_label, values) => {
      expect(await sqlState(() => insertAttempt(values))).toBe('23514');
    });

    it('keeps one open attempt per account and kind: two concurrent starts are one row', async () => {
      const start = () =>
        store.insert({
          userId: ALEX,
          kind: 'photo',
          status: 'processing',
          provider: 'none',
          selfieMediaId: SELFIE,
        });
      const results = await Promise.allSettled([start(), start()]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const refused = results.find((result) => result.status === 'rejected');
      expect(refused?.status === 'rejected' && refused.reason).toBeInstanceOf(
        OpenAttemptExistsError,
      );

      // Decided, the door opens again; another kind was never shut.
      await dataSource.query(
        `UPDATE person_verifications SET status = 'rejected', decided_at = now(), rejection_code = 'no_face'`,
      );
      await expect(start()).resolves.toMatchObject({ status: 'processing' });
      await expect(
        store.insert({
          userId: ALEX,
          kind: 'id',
          status: 'provider_pending',
          provider: 'veriff',
          providerSessionId: 's9',
        }),
      ).resolves.toMatchObject({ kind: 'id' });
    });

    it('holds one row per provider session', async () => {
      await insertAttempt({
        kind: 'id',
        status: 'provider_pending',
        provider: 'veriff',
        selfie: null,
        session: 'same',
      });
      expect(
        await sqlState(() =>
          insertAttempt({
            userId: SAM,
            kind: 'id',
            status: 'provider_pending',
            provider: 'veriff',
            selfie: null,
            session: 'same',
          }),
        ),
      ).toBe('23505');
    });
  });

  describe('the under-age escalations (P74)', () => {
    it('lists only attempts whose age signal fired, in every status the caller asks for', async () => {
      await insertAttempt({});
      await insertAttempt({ userId: SAM });
      await dataSource.query(
        `UPDATE person_verifications SET underage_suspected = true WHERE user_id = $1`,
        [SAM],
      );
      const escalated = await store.queue({
        statuses: ['review', 'rejected'],
        underage: true,
        limit: 10,
        offset: 0,
      });
      expect(escalated.items.map((row) => row.userId)).toEqual([SAM]);
      expect(escalated.total).toBe(1);

      const unfiltered = await store.queue({ statuses: ['review'], limit: 10, offset: 0 });
      expect(unfiltered.total).toBe(2);
    });
  });

  describe('the review queue under real row locks', () => {
    function service() {
      const badges = {
        setVerified: vi.fn(async () => 'granted' as const),
        holds: vi.fn(async () => false),
      };
      const notifications = { trigger: vi.fn(async () => ({ notificationId: 'n', enqueued: 1 })) };
      const verification = new PersonVerificationService(
        dataSource,
        store,
        new FakeConfig() as never,
        { isOn: async () => true } as never,
        notifications as never,
        { add: async () => ({}) } as never,
        new AuditService(dataSource),
        { providerName: async () => 'none', compare: async () => ({ available: false }) } as never,
        { usable: () => null } as never,
        badges as never,
        {
          open: async () => ({ caseId: 'dddddddd-0000-4000-8000-000000000001', opened: true }),
        } as never,
        { describe: async () => null, reviewUrls: async () => new Map() } as never,
        { profileMediaIds: async () => [] } as never,
        { record: async () => undefined } as never,
      );
      return { verification, badges, notifications };
    }

    it('lets two reviewers deciding one attempt at once end as one decision and one refusal', async () => {
      const { verification, badges } = service();
      await insertAttempt({});
      const [row] = (await dataSource.query('SELECT id FROM person_verifications')) as {
        id: string;
      }[];

      const results = await Promise.allSettled([
        verification.decide(REVIEWER_1, row?.id ?? '', { decision: 'approve', reason }),
        verification.decide(REVIEWER_2, row?.id ?? '', {
          decision: 'reject',
          rejectionCode: 'face_mismatch',
          reason: 'Not the person in the photos.',
        }),
      ]);

      const won = results.filter((result) => result.status === 'fulfilled');
      const lost = results.filter((result) => result.status === 'rejected');
      expect(won).toHaveLength(1);
      expect(lost).toHaveLength(1);
      expect(lost[0]?.status === 'rejected' && lost[0].reason).toBeInstanceOf(
        VerificationRefusedError,
      );
      expect((lost[0] as PromiseRejectedResult).reason.reason).toBe('not_in_review');

      const audits = (await dataSource.query(
        `SELECT actor_id FROM admin_audit WHERE action = 'verification.decide'`,
      )) as { actor_id: string }[];
      expect(audits).toHaveLength(1);
      const approved =
        (won[0] as PromiseFulfilledResult<{ status: string }>).value.status === 'approved';
      expect(badges.setVerified).toHaveBeenCalledTimes(approved ? 1 : 0);
    });

    it('applies one provider decision once, however many deliveries race', async () => {
      const { verification, badges } = service();
      await insertAttempt({
        kind: 'id',
        status: 'provider_pending',
        provider: 'veriff',
        selfie: null,
        session: 'sess-1',
      });
      const decision = {
        sessionId: 'sess-1',
        status: 'approved' as const,
        dateOfBirth: '1990-04-01',
        documentType: 'PASSPORT' as const,
        documentCountry: 'DE',
      };

      const outcomes = await Promise.all([
        verification.providerDecision('veriff', decision),
        verification.providerDecision('veriff', decision),
        verification.providerDecision('veriff', decision),
      ]);
      expect(outcomes.toSorted()).toEqual(['approved', 'stale', 'stale']);
      expect(badges.setVerified).toHaveBeenCalledTimes(1);

      const [row] = (await dataSource.query(
        `SELECT status, document_type, document_country, decided_by FROM person_verifications`,
      )) as Record<string, unknown>[];
      expect(row).toEqual({
        status: 'approved',
        document_type: 'PASSPORT',
        document_country: 'DE',
        decided_by: null,
      });
    });
  });

  describe('location_spoof_findings', () => {
    const finding = {
      userId: ALEX,
      findingDay: '2026-09-18',
      signals: ['impossible_velocity'],
      score: 2,
      speedKmh: 40_000,
      ipDistanceKm: null,
    };

    it('records one finding per account per day', async () => {
      expect(await store.insertFinding(finding)).not.toBeNull();
      expect(await store.insertFinding(finding)).toBeNull();
      expect(await store.insertFinding({ ...finding, findingDay: '2026-09-19' })).not.toBeNull();
    });

    it('stores an infinite speed as unknown, and refuses a signal outside the vocabulary', async () => {
      await store.insertFinding({ ...finding, speedKmh: Number.POSITIVE_INFINITY });
      const [row] = (await dataSource.query('SELECT speed_kmh FROM location_spoof_findings')) as {
        speed_kmh: number | null;
      }[];
      expect(row?.speed_kmh).toBeNull();
      expect(
        await sqlState(() =>
          dataSource.query(
            `INSERT INTO location_spoof_findings (user_id, finding_day, signals, score) VALUES ($1, '2026-09-20', ARRAY['vpn'], 1)`,
            [ALEX],
          ),
        ),
      ).toBe('23514');
    });
  });

  describe('Travel Mode and ask-match-to-verify tables', () => {
    const city = async (): Promise<string> => {
      // Only a country may be a root (`locations_root_check`).
      const [france] = (await dataSource.query(
        `INSERT INTO locations (kind, name, slug, code) VALUES ('country', 'France', 'france', 'FR') RETURNING id`,
      )) as { id: string }[];
      const [row] = (await dataSource.query(
        `INSERT INTO locations (kind, parent_id, name, slug, centroid)
         VALUES ('city', $1, 'Paris', 'paris', ST_SetSRID(ST_MakePoint(2.3522, 48.8566), 4326)) RETURNING id`,
        [france?.id],
      )) as { id: string }[];
      return row?.id ?? '';
    };

    it('drops a catalogued city with its location, and keeps one destination per dater', async () => {
      const paris = await city();
      await dataSource.query(`INSERT INTO travel_cities (location_id) VALUES ($1)`, [paris]);
      await dataSource.query(`INSERT INTO profile_travel (user_id, location_id) VALUES ($1, $2)`, [
        ALEX,
        paris,
      ]);
      expect(
        await sqlState(() =>
          dataSource.query(`INSERT INTO profile_travel (user_id, location_id) VALUES ($1, $2)`, [
            ALEX,
            paris,
          ]),
        ),
      ).toBe('23505');

      await dataSource.query(`DELETE FROM locations WHERE id = $1`, [paris]);
      expect(await dataSource.query('SELECT 1 FROM travel_cities')).toHaveLength(0);
      // No key into another module's table: the destination reads as home from now on.
      expect(await dataSource.query('SELECT 1 FROM profile_travel')).toHaveLength(1);
    });

    it('asks once per match and asker, never oneself, and goes with the match', async () => {
      const [match] = (await dataSource.query(
        // P87c: `origin` is NOT NULL with no default.
        `INSERT INTO matches (user_a, user_b, status, expires_at, origin)
         VALUES ($1, $2, 'active', now() + interval '1 day', 'mutual_like') RETURNING id`,
        [ALEX, SAM],
      )) as { id: string }[];
      const ask = (requester: string, target: string) =>
        dataSource.query(
          `INSERT INTO match_verification_requests (match_id, requester_id, target_id) VALUES ($1, $2, $3)`,
          [match?.id, requester, target],
        );
      expect(await sqlState(() => ask(ALEX, SAM))).toBe('');
      expect(await sqlState(() => ask(ALEX, SAM))).toBe('23505');
      expect(await sqlState(() => ask(SAM, ALEX))).toBe('');
      expect(await sqlState(() => ask(SAM, SAM))).toBe('23514');

      await dataSource.query(`DELETE FROM matches WHERE id = $1`, [match?.id]);
      expect(await dataSource.query('SELECT 1 FROM match_verification_requests')).toHaveLength(0);
    });
  });

  it('erases an account’s attempts and findings, and exports what it may be told', async () => {
    await insertAttempt({ status: 'rejected', decidedAt: new Date(), rejectionCode: 'no_face' });
    await insertAttempt({ userId: SAM });
    await store.insertFinding({
      userId: ALEX,
      findingDay: '2026-09-18',
      signals: ['ip_distance'],
      score: 1,
      speedKmh: null,
      ipDistanceKm: 900,
    });

    const registry = new DataRightsRegistry();
    new VerificationDataRightsContributor(registry, store).onModuleInit();

    const exported = JSON.stringify(await registry.exportAll(ALEX));
    expect(exported).toContain('"rejectionCode":"no_face"');
    expect(exported).toContain('"signals":["ip_distance"]');
    expect(exported).not.toContain('compareScore');

    await registry.eraseAll(ALEX);
    expect(await dataSource.query('SELECT user_id FROM person_verifications')).toEqual([
      { user_id: SAM },
    ]);
    expect(await dataSource.query('SELECT 1 FROM location_spoof_findings')).toHaveLength(0);
  });
});
