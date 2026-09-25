/**
 * The CMS — P90 · TASK-090a (`CMS-1`; feature map §35; ADR-116).
 *
 * PDD §4 gives `CMS-*` to the **cms** module and names no table. Three:
 *
 * - `cms_documents` — one row per page, legal document, homepage band,
 *   navigation menu, announcement or SEO entry, holding its **draft** and what
 *   is **live**. `(type, key)` is unique: one `terms`, one `footer` menu.
 * - `cms_document_revisions` — every publish, frozen. **Append-only by
 *   trigger** (`admin_audit`'s arrangement): a legal version somebody accepted
 *   must still say what they accepted.
 * - `legal_acceptances` — who accepted which version of which legal document.
 *
 * ## Properties the database holds
 *
 * 1. **A status is a catalogue value**, and so are a type and a legal kind.
 * 2. **Live means a body**: `status = 'published'` exactly when there is a
 *    published body, a live version and a publication time.
 * 3. **A draft has never been published**: `status = 'draft'` exactly when no
 *    version has been allocated. `version_seq` is the last revision number,
 *    bumped under the row lock (P58/P87b: a sequence on the parent, never a
 *    count of children), and the live version is never ahead of it.
 * 4. **A revision is never rewritten or removed**, and a document with
 *    revisions cannot be deleted (`ON DELETE RESTRICT`) — only a draft that
 *    was never published can.
 * 5. **One acceptance per account, kind and version.** Accepting twice is the
 *    same row, which is what makes the route idempotent.
 *
 * ## What is deliberately absent
 *
 * **An IP address or a device** on an acceptance (CLAUDE.md: never an IP, in
 * any form) — the row records which account agreed to which text, when, in
 * which language and from which platform.
 *
 * **A foreign key to `users` or `media`** — module boundaries. An account's
 * acceptances are erased by the module's data-rights contributor; a document's
 * image ids are checked by the media pipeline when a surface resolves them.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  CMS_DOCUMENT_STATUSES,
  CMS_DOCUMENT_TYPES,
  FLAG_PLATFORMS,
  LEGAL_DOCUMENT_KINDS,
} from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateCms1789008000000 implements MigrationInterface {
  name = 'CreateCms1789008000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE cms_documents (
        id                 uuid        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
        type               text        NOT NULL,
        key                text        NOT NULL,
        status             text        NOT NULL DEFAULT 'draft',
        draft_json         jsonb       NOT NULL,
        published_json     jsonb       NULL,
        published_version  int         NULL,
        published_at       timestamptz NULL,
        published_by       uuid        NULL,
        version_seq        int         NOT NULL DEFAULT 0,
        updated_by         uuid        NULL,
        created_at         timestamptz NOT NULL DEFAULT now(),
        updated_at         timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT cms_documents_type_key_key UNIQUE (type, key),
        CONSTRAINT cms_documents_type_check CHECK (type IN (${list(CMS_DOCUMENT_TYPES)})),
        CONSTRAINT cms_documents_status_check CHECK (status IN (${list(CMS_DOCUMENT_STATUSES)})),
        CONSTRAINT cms_documents_live_check CHECK (
          (status = 'published') = (published_json IS NOT NULL)
          AND (published_json IS NULL) = (published_version IS NULL)
          AND (published_json IS NULL) = (published_at IS NULL)
        ),
        CONSTRAINT cms_documents_draft_check CHECK ((status = 'draft') = (version_seq = 0)),
        CONSTRAINT cms_documents_version_check CHECK (
          version_seq >= 0 AND (published_version IS NULL OR published_version BETWEEN 1 AND version_seq)
        )
      )
    `);
    // Every public read is "the live documents of one type".
    await queryRunner.query(
      `CREATE INDEX cms_documents_live_idx ON cms_documents (type, key) WHERE status = 'published'`,
    );
    // The console's list, newest edit first.
    await queryRunner.query(
      `CREATE INDEX cms_documents_updated_idx ON cms_documents (type, updated_at DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE cms_document_revisions (
        document_id          uuid        NOT NULL REFERENCES cms_documents (id) ON DELETE RESTRICT,
        version              int         NOT NULL,
        body_json            jsonb       NOT NULL,
        requires_acceptance  boolean     NOT NULL DEFAULT false,
        published_at         timestamptz NOT NULL DEFAULT now(),
        published_by         uuid        NULL,
        PRIMARY KEY (document_id, version),
        CONSTRAINT cms_document_revisions_version_check CHECK (version > 0)
      )
    `);

    await queryRunner.query(`
      CREATE FUNCTION cms_document_revisions_append_only() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'cms_document_revisions is append-only; % is not permitted', TG_OP
          USING ERRCODE = '0A000';
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER cms_document_revisions_no_mutation
        BEFORE UPDATE OR DELETE ON cms_document_revisions
        FOR EACH ROW EXECUTE FUNCTION cms_document_revisions_append_only()
    `);
    // Statement-level: TRUNCATE never fires a row-level trigger.
    await queryRunner.query(`
      CREATE TRIGGER cms_document_revisions_no_truncate
        BEFORE TRUNCATE ON cms_document_revisions
        FOR EACH STATEMENT EXECUTE FUNCTION cms_document_revisions_append_only()
    `);

    await queryRunner.query(`
      CREATE TABLE legal_acceptances (
        id           uuid        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id      uuid        NOT NULL,
        kind         text        NOT NULL,
        version      int         NOT NULL,
        locale       text        NULL,
        platform     text        NULL,
        accepted_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT legal_acceptances_once_key UNIQUE (user_id, kind, version),
        CONSTRAINT legal_acceptances_kind_check CHECK (kind IN (${list(LEGAL_DOCUMENT_KINDS)})),
        CONSTRAINT legal_acceptances_platform_check CHECK (platform IN (${list(FLAG_PLATFORMS)})),
        CONSTRAINT legal_acceptances_version_check CHECK (version > 0)
      )
    `);
    // The console's per-version counts.
    await queryRunner.query(
      `CREATE INDEX legal_acceptances_version_idx ON legal_acceptances (kind, version)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS legal_acceptances');
    // Triggers go with the table; the function has to be named.
    await queryRunner.query('DROP TABLE IF EXISTS cms_document_revisions');
    await queryRunner.query('DROP FUNCTION IF EXISTS cms_document_revisions_append_only()');
    await queryRunner.query('DROP TABLE IF EXISTS cms_documents');
  }
}
