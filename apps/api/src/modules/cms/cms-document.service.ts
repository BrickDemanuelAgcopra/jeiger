/**
 * Writing the CMS (P90 · `CMS-1`; ADR-116 §1–§3) — the console's half.
 *
 * ## The life of a document
 *
 * `create` stores a **draft**; `saveDraft` replaces it; `publish` freezes the
 * draft into the next numbered **revision** and makes it **live**;
 * `unpublish` takes it down (the revisions stay); `restore` copies a revision
 * back into the draft; `delete` removes a document that was never published.
 * Nothing but `publish` and `unpublish` changes what a reader sees.
 *
 * ## The order inside a decision
 *
 * Lock the row → re-read → validate → write → append the revision → write the
 * `admin_audit` row, all in one transaction; **then**, after commit, announce
 * and push the revalidation (`CmsAnnouncer`). A publish that rolls back has
 * announced nothing, and a revalidation that fails has undone nothing.
 *
 * ## What a publish refuses
 *
 * A draft that no longer parses (a schema tightened since it was saved), a
 * draft missing the platform's default language anywhere (a published
 * document must render for everybody — the fallback is that language), and a
 * draft identical to what is live: a second revision with the same body would
 * be a version nobody can tell from the first, and for a legal document
 * marked `requiresAcceptance` it would ask every account to accept the same
 * text again.
 */

import { isDeepStrictEqual } from 'node:util';

import { Injectable } from '@nestjs/common';
import {
  CMS_BODY_SCHEMAS,
  CMS_KEY_SCHEMAS,
  cmsBodyKind,
  cmsBodyLocales,
  cmsMissingLocale,
  type CmsDocumentDetail,
  type CmsDocumentKind,
  type CmsDocumentList,
  type CmsDocumentStatus,
  type CmsDocumentSummary,
  type CmsDocumentType,
  type CmsRevisionDetail,
  type LegalAcceptanceCounts,
  type LegalDocumentKind,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { AuditService } from '../config/audit.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { CmsAnnouncer } from './cms.announcer.js';
import { CMS_AUDIT_ACTIONS, CMS_AUDIT_ENTITY_TYPE } from './cms.constants.js';
import {
  CmsRejectedError,
  cmsNotFound,
  fieldErrorsOf,
  invalidCmsDocument,
  type CmsFieldError,
} from './cms-errors.js';
import { CmsStore } from './cms.store.js';
import type { CmsDocumentRow, CmsRevisionRow } from './entities/cms.entities.js';

export interface CmsListQuery {
  readonly type?: CmsDocumentType | undefined;
  readonly status?: CmsDocumentStatus | undefined;
  readonly kinds?: readonly CmsDocumentKind[] | undefined;
  readonly limit: number;
  readonly offset: number;
}

/** What `admin_audit` records of a document: its identity and state, never the whole body twice. */
function audited(row: CmsDocumentRow): Record<string, unknown> {
  return {
    type: row.type,
    key: row.key,
    status: row.status,
    publishedVersion: row.publishedVersion,
    draft: row.draftJson,
  };
}

@Injectable()
export class CmsDocumentService {
  constructor(
    private readonly store: CmsStore,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    private readonly announcer: CmsAnnouncer,
  ) {}

  /* ------------------------------------------------------------------ reads */

  async list(query: CmsListQuery): Promise<CmsDocumentList> {
    const { rows, total } = await this.store.list(query);
    return { items: rows.map((row) => summaryOf(row)), total };
  }

  async detail(id: string): Promise<CmsDocumentDetail> {
    const row = await this.store.findById(id);
    if (row === undefined) throw cmsNotFound();
    const revisions = await this.store.revisions(id);
    return detailOf(row, revisions);
  }

  async revision(id: string, version: number): Promise<CmsRevisionDetail> {
    const revision = await this.store.revision(id, version);
    if (revision === undefined) throw cmsNotFound('revision');
    return { ...revisionSummaryOf(revision), body: revision.bodyJson };
  }

  /** Counts per published version of one legal document — numbers, never people. */
  async acceptanceCounts(kind: LegalDocumentKind): Promise<LegalAcceptanceCounts> {
    const document = await this.store.findByKey('legal', kind);
    if (document === undefined) return { kind, versions: [] };
    const [revisions, counts] = await Promise.all([
      this.store.revisions(document.id),
      this.store.acceptanceCounts(kind),
    ]);
    const byVersion = new Map(counts.map((count) => [count.version, count.acceptances]));
    return {
      kind,
      versions: revisions.map((revision) => ({
        version: revision.version,
        requiresAcceptance: revision.requiresAcceptance,
        publishedAt: revision.publishedAt.toISOString(),
        acceptances: byVersion.get(revision.version) ?? 0,
      })),
    };
  }

  /* ----------------------------------------------------------------- writes */

  async create(
    type: CmsDocumentType,
    key: string,
    draft: unknown,
    actorId: string,
  ): Promise<CmsDocumentDetail> {
    const parsedKey = CMS_KEY_SCHEMAS[type].safeParse(key);
    const body = parseBody(type, draft);
    if (!parsedKey.success) {
      throw invalidCmsDocument([...fieldErrorsOf(parsedKey.error, 'key'), ...body.errors]);
    }
    if (body.errors.length > 0) throw invalidCmsDocument(body.errors);

    return this.store.transaction(async (manager) => {
      const row = await this.store.insertDraft(
        { type, key: parsedKey.data, draftJson: body.value, updatedBy: actorId },
        manager,
      );
      if (row === undefined) {
        throw new CmsRejectedError(
          'document_exists',
          `There is already a ${type} called "${parsedKey.data}".`,
        );
      }
      await this.audit.record(
        {
          actorId,
          action: CMS_AUDIT_ACTIONS.create,
          entityType: CMS_AUDIT_ENTITY_TYPE,
          entityId: row.id,
          after: audited(row),
        },
        manager,
      );
      return detailOf(row, []);
    });
  }

  async saveDraft(id: string, draft: unknown, actorId: string): Promise<CmsDocumentDetail> {
    return this.store.transaction(async (manager) => {
      const row = await this.lockOrThrow(id, manager);
      const body = parseBody(row.type, draft);
      if (body.errors.length > 0) throw invalidCmsDocument(body.errors);

      const before = audited(row);
      await this.store.updateDraft(id, body.value, actorId, manager);
      const after = await this.reread(id, manager);
      await this.audit.record(
        {
          actorId,
          action: CMS_AUDIT_ACTIONS.saveDraft,
          entityType: CMS_AUDIT_ENTITY_TYPE,
          entityId: id,
          before,
          after: audited(after),
        },
        manager,
      );
      return detailOf(after, await this.store.revisions(id, manager));
    });
  }

  async publish(id: string, actorId: string, now: Date = new Date()): Promise<CmsDocumentDetail> {
    const defaultLocale = await this.config.get('locale.default_language');

    const { row, version, revisions } = await this.store.transaction(async (manager) => {
      const current = await this.lockOrThrow(id, manager);
      const body = parseBody(current.type, current.draftJson);
      if (body.errors.length > 0) throw invalidCmsDocument(body.errors);

      const missing = cmsMissingLocale(current.type, body.value, defaultLocale);
      if (missing.length > 0) {
        throw invalidCmsDocument(
          missing.map((path) => ({
            field: path.join('.'),
            code: 'missing_default_locale',
            message: `Add the platform's default language (${defaultLocale}) before publishing.`,
          })),
        );
      }
      if (current.status === 'published' && isDeepStrictEqual(current.publishedJson, body.value)) {
        throw new CmsRejectedError(
          'nothing_to_publish',
          'The draft is what is already live; there is nothing to publish.',
        );
      }

      const next = await this.store.publishNext(
        id,
        { bodyJson: body.value, at: now, by: actorId },
        manager,
      );
      await this.store.insertRevision(
        {
          documentId: id,
          version: next,
          bodyJson: body.value,
          requiresAcceptance: requiresAcceptanceOf(current.type, body.value),
          publishedAt: now,
          publishedBy: actorId,
        },
        manager,
      );
      const after = await this.reread(id, manager);
      await this.audit.record(
        {
          actorId,
          action: CMS_AUDIT_ACTIONS.publish,
          entityType: CMS_AUDIT_ENTITY_TYPE,
          entityId: id,
          before: audited(current),
          after: { ...audited(after), version: next },
        },
        manager,
      );
      return { row: after, version: next, revisions: await this.store.revisions(id, manager) };
    });

    await this.announcer.changed(row, 'published', version, actorId);
    return detailOf(row, revisions);
  }

  async unpublish(id: string, actorId: string): Promise<CmsDocumentDetail> {
    const { row, revisions } = await this.store.transaction(async (manager) => {
      const current = await this.lockOrThrow(id, manager);
      if (current.status !== 'published') {
        throw new CmsRejectedError('not_published', 'This document is not live.');
      }
      await this.store.setUnpublished(id, actorId, manager);
      const after = await this.reread(id, manager);
      await this.audit.record(
        {
          actorId,
          action: CMS_AUDIT_ACTIONS.unpublish,
          entityType: CMS_AUDIT_ENTITY_TYPE,
          entityId: id,
          before: audited(current),
          after: audited(after),
        },
        manager,
      );
      return { row: after, revisions: await this.store.revisions(id, manager) };
    });

    await this.announcer.changed(row, 'unpublished', null, actorId);
    return detailOf(row, revisions);
  }

  /** Copy a revision back into the draft. Changes nothing live. */
  async restore(id: string, version: number, actorId: string): Promise<CmsDocumentDetail> {
    return this.store.transaction(async (manager) => {
      const current = await this.lockOrThrow(id, manager);
      const revision = await this.store.revision(id, version, manager);
      if (revision === undefined) throw cmsNotFound('revision');
      // A schema that tightened since the revision was published refuses it
      // here, where an editor can see why, rather than at the next publish.
      const body = parseBody(current.type, revision.bodyJson);
      if (body.errors.length > 0) throw invalidCmsDocument(body.errors);

      await this.store.updateDraft(id, body.value, actorId, manager);
      const after = await this.reread(id, manager);
      await this.audit.record(
        {
          actorId,
          action: CMS_AUDIT_ACTIONS.restore,
          entityType: CMS_AUDIT_ENTITY_TYPE,
          entityId: id,
          before: audited(current),
          after: { ...audited(after), restoredVersion: version },
        },
        manager,
      );
      return detailOf(after, await this.store.revisions(id, manager));
    });
  }

  /**
   * Only a document that was never published. Anything with a revision is
   * history somebody may have read — and for a legal document, accepted — so
   * it can be unpublished but never removed.
   */
  async delete(id: string, actorId: string): Promise<void> {
    await this.store.transaction(async (manager) => {
      const current = await this.lockOrThrow(id, manager);
      if (current.status !== 'draft') {
        throw new CmsRejectedError(
          'published_document',
          'A document that has been published keeps its history; unpublish it instead.',
        );
      }
      await this.store.deleteDocument(id, manager);
      await this.audit.record(
        {
          actorId,
          action: CMS_AUDIT_ACTIONS.delete,
          entityType: CMS_AUDIT_ENTITY_TYPE,
          entityId: id,
          before: audited(current),
        },
        manager,
      );
    });
  }

  /* ---------------------------------------------------------------- private */

  private async lockOrThrow(id: string, manager: EntityManager): Promise<CmsDocumentRow> {
    const row = await this.store.lock(id, manager);
    if (row === undefined) throw cmsNotFound();
    return row;
  }

  private async reread(id: string, manager: EntityManager): Promise<CmsDocumentRow> {
    const row = await this.store.findById(id, manager);
    if (row === undefined) throw cmsNotFound();
    return row;
  }
}

/* ------------------------------------------------------------------- helpers */

function parseBody(
  type: CmsDocumentType,
  draft: unknown,
): { value: unknown; errors: CmsFieldError[] } {
  const parsed = CMS_BODY_SCHEMAS[type].safeParse(draft);
  return parsed.success
    ? { value: parsed.data, errors: [] }
    : { value: undefined, errors: fieldErrorsOf(parsed.error, 'draft') };
}

function requiresAcceptanceOf(type: CmsDocumentType, body: unknown): boolean {
  return type === 'legal' && (body as { requiresAcceptance: boolean }).requiresAcceptance;
}

export function summaryOf(row: CmsDocumentRow): CmsDocumentSummary {
  return {
    id: row.id,
    type: row.type,
    key: row.key,
    status: row.status,
    kind: cmsBodyKind(row.type, row.draftJson),
    publishedVersion: row.publishedVersion,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    hasUnpublishedChanges:
      row.status !== 'published' || !isDeepStrictEqual(row.publishedJson, row.draftJson),
    locales: localesOf(row),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function localesOf(row: CmsDocumentRow): string[] {
  try {
    return cmsBodyLocales(row.type, row.draftJson);
  } catch {
    // A draft stored before a schema change may not have the shape the
    // reader expects; the list is a coverage aid, not a place to fail.
    return [];
  }
}

function revisionSummaryOf(revision: CmsRevisionRow) {
  return {
    version: revision.version,
    requiresAcceptance: revision.requiresAcceptance,
    publishedAt: revision.publishedAt.toISOString(),
    publishedBy: revision.publishedBy,
  };
}

function detailOf(row: CmsDocumentRow, revisions: readonly CmsRevisionRow[]): CmsDocumentDetail {
  return {
    ...summaryOf(row),
    draft: row.draftJson,
    published: row.publishedJson ?? null,
    revisions: revisions.map((revision) => revisionSummaryOf(revision)),
  };
}
