/* oxlint-disable no-await-in-loop -- migrations run in order. */
/**
 * The CMS against PostgreSQL (P90 · `CMS-1`; ADR-116). What only a real
 * database can show:
 *
 * - a revision is **append-only by trigger** — UPDATE, DELETE and TRUNCATE are
 *   refused, and a document with revisions cannot be deleted;
 * - the CHECKs refuse a live document without a body, a draft with a version,
 *   and a live version ahead of the sequence;
 * - two publishes racing on one draft produce **one** revision, because the
 *   second waits on the row lock and then finds nothing to publish;
 * - an acceptance is one row per account, kind and version;
 * - `media_owner_type_check` accepts `cms`, and the seeded
 *   `media.public_owner_types` row gained it only because nobody had edited it.
 *
 * Every migration is applied (the P89a helper), so a table this module
 * borrows — `media`, `config`, `admin_audit` — is the real one.
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';
import { CmsDocumentService } from '../../src/modules/cms/cms-document.service.js';
import { CmsStore } from '../../src/modules/cms/cms.store.js';
import { LegalAcceptanceService } from '../../src/modules/cms/legal-acceptance.service.js';
import { legalBody, pageBody, seoBody } from '../modules/cms/support/cms-bodies.js';
import { RecordingAnnouncer, RegionalConfigStore } from '../modules/cms/support/cms-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 8,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');

/**
 * A store that **pauses between a publish's read and its write** until every
 * racer has arrived, or `waitMs` has passed. Without it, `Promise.all` makes
 * three publishes concurrent but rarely overlapping, and a removed row lock
 * still passes (P80: force the overlap the test is about). With the lock, the
 * first racer waits out `waitMs` alone while the others queue on the lock;
 * without it, all three reach the write having read a draft.
 */
class PausingStore extends CmsStore {
  private arrived = 0;
  private release: (() => void) | undefined;
  private readonly gate: Promise<void>;

  constructor(
    dataSource: DataSource,
    private readonly racers: number,
    private readonly waitMs: number,
  ) {
    super(dataSource);
    this.gate = new Promise<void>((resolve) => {
      this.release = resolve;
    });
  }

  override async publishNext(
    ...args: Parameters<CmsStore['publishNext']>
  ): ReturnType<CmsStore['publishNext']> {
    this.arrived += 1;
    if (this.arrived >= this.racers) this.release?.();
    await Promise.race([
      this.gate,
      new Promise<void>((resolve) => {
        setTimeout(resolve, this.waitMs);
      }),
    ]);
    return super.publishNext(...args);
  }
}
const EDITOR = '0e0e0e0e-0000-4000-8000-000000000001';
const USER = '0e0e0e0e-0000-4000-8000-0000000000a1';

async function allMigrations(): Promise<MigrationInterface[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+-.+\.ts$/u.test(name))
    .toSorted();
  const migrations: MigrationInterface[] = [];
  for (const file of files) {
    const module = (await import(pathToFileURL(join(MIGRATIONS_DIR, file)).href)) as Record<
      string,
      unknown
    >;
    for (const exported of Object.values(module)) {
      if (typeof exported === 'function' && /\d{13}$/u.test(exported.name)) {
        migrations.push(new (exported as new () => MigrationInterface)());
      }
    }
  }
  return migrations;
}

describe('the CMS against PostgreSQL', () => {
  let dataSource: DataSource;
  let store: CmsStore;
  let announcer: RecordingAnnouncer;
  let documents: CmsDocumentService;
  let acceptances: LegalAcceptanceService;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
    const runner = dataSource.createQueryRunner();
    try {
      for (const migration of await allMigrations()) await migration.up(runner);
    } finally {
      await runner.release();
    }
    store = new CmsStore(dataSource);
  }, 300_000);

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('DELETE FROM legal_acceptances');
    // Revisions are append-only, so the fixture resets by recreating nothing:
    // every test uses its own keys instead.
    announcer = new RecordingAnnouncer();
    documents = new CmsDocumentService(
      store,
      new RegionalConfigStore() as unknown as ConfigStore,
      new AuditService(dataSource),
      announcer.asAnnouncer(),
    );
    acceptances = new LegalAcceptanceService(store, announcer.asAnnouncer());
  });

  it('publishes through the real store, auditing each write', async () => {
    const { id } = await documents.create('page', 'integration-about', pageBody(), EDITOR);
    const published = await documents.publish(id, EDITOR);
    expect(published).toMatchObject({ status: 'published', publishedVersion: 1 });
    expect(published.hasUnpublishedChanges).toBe(false);

    const audit = (await dataSource.query(
      `SELECT action FROM admin_audit WHERE entity_id = $1 ORDER BY at, id`,
      [id],
    )) as { action: string }[];
    expect(audit.map((row) => row.action)).toEqual(['cms.document.create', 'cms.document.publish']);
  });

  it('filters the console list by the draft’s kind, and reports it on each row', async () => {
    // P90c · Homepage and Featured Content are one type split by kind; the
    // filter is `draft_json->>'kind'`, which only the real database can check.
    const help = await documents.create(
      'page',
      'integration-help',
      pageBody({ kind: 'help' }),
      EDITOR,
    );
    await documents.create('seo', '/integration-kind', seoBody(), EDITOR);

    const onlyHelp = await documents.list({
      type: 'page',
      kinds: ['help', 'faq'],
      limit: 50,
      offset: 0,
    });
    expect(onlyHelp.items.map((item) => item.id)).toContain(help.id);
    expect(onlyHelp.items.every((item) => item.kind === 'help' || item.kind === 'faq')).toBe(true);
    expect(onlyHelp.total).toBe(onlyHelp.items.length);

    const seo = await documents.list({ type: 'seo', limit: 50, offset: 0 });
    expect(seo.items.find((item) => item.key === '/integration-kind')?.kind).toBeNull();
    const noneMatch = await documents.list({ type: 'seo', kinds: ['help'], limit: 50, offset: 0 });
    expect(noneMatch.items).toEqual([]);
  });

  it('refuses to rewrite, remove or truncate a revision', async () => {
    const { id } = await documents.create('page', 'integration-frozen', pageBody(), EDITOR);
    await documents.publish(id, EDITOR);

    await expect(
      dataSource.query(
        `UPDATE cms_document_revisions SET body_json = '{}'::jsonb WHERE document_id = $1`,
        [id],
      ),
    ).rejects.toThrow(/append-only/u);
    await expect(
      dataSource.query(`DELETE FROM cms_document_revisions WHERE document_id = $1`, [id]),
    ).rejects.toThrow(/append-only/u);
    await expect(dataSource.query('TRUNCATE cms_document_revisions CASCADE')).rejects.toThrow(
      /append-only/u,
    );
    // …and the parent cannot be deleted out from under them.
    await expect(dataSource.query(`DELETE FROM cms_documents WHERE id = $1`, [id])).rejects.toThrow(
      /foreign key|violates/u,
    );
  });

  it('holds the live and draft invariants as CHECKs', async () => {
    // Live with no body.
    await expect(
      dataSource.query(
        `INSERT INTO cms_documents (type, key, status, draft_json, version_seq)
         VALUES ('page', 'check-live', 'published', '{}'::jsonb, 1)`,
      ),
    ).rejects.toThrow(/cms_documents_live_check/u);
    // A draft that claims a version.
    await expect(
      dataSource.query(
        `INSERT INTO cms_documents (type, key, status, draft_json, version_seq)
         VALUES ('page', 'check-draft', 'draft', '{}'::jsonb, 1)`,
      ),
    ).rejects.toThrow(/cms_documents_draft_check/u);
    // A live version ahead of the sequence.
    await expect(
      dataSource.query(
        `INSERT INTO cms_documents
           (type, key, status, draft_json, published_json, published_version, published_at, version_seq)
         VALUES ('page', 'check-ahead', 'published', '{}'::jsonb, '{}'::jsonb, 2, now(), 1)`,
      ),
    ).rejects.toThrow(/cms_documents_version_check/u);
    // An unknown type.
    await expect(
      dataSource.query(
        `INSERT INTO cms_documents (type, key, draft_json) VALUES ('wiki', 'x', '{}'::jsonb)`,
      ),
    ).rejects.toThrow(/cms_documents_type_check/u);
  });

  it('turns three racing publishes of one draft into one revision', async () => {
    const { id } = await documents.create('page', 'integration-race', pageBody(), EDITOR);
    const racing = new CmsDocumentService(
      new PausingStore(dataSource, 3, 400),
      new RegionalConfigStore() as unknown as ConfigStore,
      new AuditService(dataSource),
      announcer.asAnnouncer(),
    );
    const results = await Promise.allSettled([
      racing.publish(id, EDITOR),
      racing.publish(id, EDITOR),
      racing.publish(id, EDITOR),
    ]);

    // The invariant, not the schedule: however they interleave, one revision.
    const revisions = (await dataSource.query(
      `SELECT version FROM cms_document_revisions WHERE document_id = $1`,
      [id],
    )) as { version: number }[];
    expect(revisions).toEqual([{ version: 1 }]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    for (const result of results) {
      if (result.status === 'rejected') {
        expect(result.reason).toMatchObject({ reason: 'nothing_to_publish' });
      }
    }
  });

  it('allocates versions from the parent’s sequence across publishes', async () => {
    const { id } = await documents.create('legal', 'terms', legalBody(true), EDITOR);
    await documents.publish(id, EDITOR);
    await documents.saveDraft(id, legalBody(false, 'Typo fixed.'), EDITOR);
    await documents.publish(id, EDITOR);
    const rows = (await dataSource.query(
      `SELECT version, requires_acceptance FROM cms_document_revisions
        WHERE document_id = $1 ORDER BY version`,
      [id],
    )) as { version: number; requires_acceptance: boolean }[];
    expect(rows).toEqual([
      { version: 1, requires_acceptance: true },
      { version: 2, requires_acceptance: false },
    ]);
    expect(await store.requiredVersions([id])).toEqual(new Map([[id, 1]]));

    // Accept the current version, twice: one row.
    await acceptances.accept({
      userId: USER,
      kind: 'terms',
      version: 2,
      locale: 'en',
      platform: 'web',
    });
    await acceptances.accept({
      userId: USER,
      kind: 'terms',
      version: 2,
      locale: 'en',
      platform: 'web',
    });
    const [{ count }] = (await dataSource.query(
      `SELECT count(*)::int AS count FROM legal_acceptances WHERE user_id = $1`,
      [USER],
    )) as [{ count: number }];
    expect(count).toBe(1);
    expect(announcer.acceptances).toHaveLength(1);
    await expect(
      acceptances.accept({ userId: USER, kind: 'terms', version: 1, locale: null, platform: null }),
    ).rejects.toMatchObject({ reason: 'version_not_current', details: { currentVersion: 2 } });

    // Erasure removes the account's acceptances and nothing else.
    expect(await store.eraseAcceptancesOf(USER)).toBe(1);
    expect(await store.acceptancesOf(USER)).toEqual([]);
  });

  it('refuses an acceptance platform outside the catalogue', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO legal_acceptances (user_id, kind, version, platform) VALUES ($1, 'terms', 1, 'tv')`,
        [USER],
      ),
    ).rejects.toThrow(/legal_acceptances_platform_check/u);
  });

  it('accepts cms media, and made cms public on the untouched seeded row', async () => {
    const [inserted] = (await dataSource.query(
      `INSERT INTO media (owner_type, owner_id, kind, original_key, original_mime, content_hash,
                          byte_size, uploaded_by)
       VALUES ('cms', $1, 'image', 'cms/probe.webp', 'image/webp', 'probe', 1, $1)
       RETURNING owner_type`,
      [EDITOR],
    )) as [{ owner_type: string }];
    expect(inserted.owner_type).toBe('cms');

    const [row] = (await dataSource.query(
      `SELECT value_json FROM config WHERE key = 'media.public_owner_types' AND scope = 'global'`,
    )) as [{ value_json: string[] }];
    expect(row.value_json).toContain('cms');
  });
});
