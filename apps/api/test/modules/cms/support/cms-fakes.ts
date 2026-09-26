/**
 * In-memory stand-ins for the CMS's collaborators (P90).
 *
 * `FakeCmsStore.transaction` **restores its state when the work throws**, so a
 * test can assert what a rolled-back decision left behind — nothing — rather
 * than trusting a service to have written nothing before it failed.
 */

import { randomUUID } from 'node:crypto';

import type { EntityManager } from 'typeorm';
import type { CmsDocumentType, LegalDocumentKind } from '@jeiger/contracts';

import type { CmsAnnouncer, CmsChange } from '../../../../src/modules/cms/cms.announcer.js';
import type { CmsListFilter, NewAcceptance } from '../../../../src/modules/cms/cms.store.js';
import type {
  CmsDocumentRow,
  CmsRevisionRow,
  LegalAcceptanceRow,
} from '../../../../src/modules/cms/entities/cms.entities.js';

const MANAGER = {} as EntityManager;

interface State {
  documents: Map<string, CmsDocumentRow>;
  revisions: CmsRevisionRow[];
  acceptances: LegalAcceptanceRow[];
}

const clone = (state: State): State => structuredClone(state);

export class FakeCmsStore {
  state: State = { documents: new Map(), revisions: [], acceptances: [] };
  /** How many transactions ran — and so how many row locks were taken. */
  transactions = 0;
  locks: { id: string; mode: 'update' | 'share' }[] = [];

  async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    this.transactions += 1;
    const snapshot = clone(this.state);
    try {
      return await work(MANAGER);
    } catch (error) {
      this.state = snapshot;
      throw error;
    }
  }

  async findById(id: string): Promise<CmsDocumentRow | undefined> {
    const row = this.state.documents.get(id);
    return row === undefined ? undefined : structuredClone(row);
  }

  async findByKey(type: CmsDocumentType, key: string): Promise<CmsDocumentRow | undefined> {
    const row = [...this.state.documents.values()].find(
      (document) => document.type === type && document.key === key,
    );
    return row === undefined ? undefined : structuredClone(row);
  }

  async lock(id: string): Promise<CmsDocumentRow | undefined> {
    this.locks.push({ id, mode: 'update' });
    return this.findById(id);
  }

  async lockShared(id: string): Promise<CmsDocumentRow | undefined> {
    this.locks.push({ id, mode: 'share' });
    return this.findById(id);
  }

  async insertDraft(row: {
    type: CmsDocumentType;
    key: string;
    draftJson: unknown;
    updatedBy: string;
  }): Promise<CmsDocumentRow | undefined> {
    if ((await this.findByKey(row.type, row.key)) !== undefined) return undefined;
    const now = new Date();
    const document: CmsDocumentRow = {
      id: randomUUID(),
      type: row.type,
      key: row.key,
      status: 'draft',
      draftJson: structuredClone(row.draftJson),
      publishedJson: null,
      publishedVersion: null,
      publishedAt: null,
      publishedBy: null,
      versionSeq: 0,
      updatedBy: row.updatedBy,
      createdAt: now,
      updatedAt: now,
    };
    this.state.documents.set(document.id, document);
    return structuredClone(document);
  }

  async updateDraft(id: string, draftJson: unknown, updatedBy: string): Promise<void> {
    const row = this.must(id);
    row.draftJson = structuredClone(draftJson);
    row.updatedBy = updatedBy;
    row.updatedAt = new Date();
  }

  async insertRevision(row: {
    documentId: string;
    version: number;
    bodyJson: unknown;
    requiresAcceptance: boolean;
    publishedAt: Date;
    publishedBy: string;
  }): Promise<void> {
    if (
      this.state.revisions.some(
        (revision) => revision.documentId === row.documentId && revision.version === row.version,
      )
    ) {
      throw new Error('duplicate revision');
    }
    this.state.revisions.push({ ...row, bodyJson: structuredClone(row.bodyJson) });
  }

  async publishNext(
    id: string,
    live: { bodyJson: unknown; at: Date; by: string },
  ): Promise<number> {
    const row = this.must(id);
    row.versionSeq += 1;
    row.status = 'published';
    row.publishedJson = structuredClone(live.bodyJson);
    row.publishedVersion = row.versionSeq;
    row.publishedAt = live.at;
    row.publishedBy = live.by;
    return row.versionSeq;
  }

  /** Test-only: go live at a version the test chooses, as a real publish would leave it. */
  async forceLive(id: string, bodyJson: unknown, version: number, at = new Date()): Promise<void> {
    const row = this.must(id);
    row.versionSeq = Math.max(row.versionSeq, version);
    row.status = 'published';
    row.publishedJson = structuredClone(bodyJson);
    row.publishedVersion = version;
    row.publishedAt = at;
    row.publishedBy = null;
  }

  async setUnpublished(id: string): Promise<void> {
    const row = this.must(id);
    row.status = 'unpublished';
    row.publishedJson = null;
    row.publishedVersion = null;
    row.publishedAt = null;
    row.publishedBy = null;
  }

  async deleteDocument(id: string): Promise<void> {
    if (this.state.revisions.some((revision) => revision.documentId === id)) {
      throw new Error('ON DELETE RESTRICT: the document has revisions');
    }
    this.state.documents.delete(id);
  }

  async list(filter: CmsListFilter): Promise<{ rows: CmsDocumentRow[]; total: number }> {
    const all = [...this.state.documents.values()].filter(
      (row) =>
        (filter.type === undefined || row.type === filter.type) &&
        (filter.status === undefined || row.status === filter.status) &&
        (filter.kinds === undefined ||
          filter.kinds.length === 0 ||
          filter.kinds.includes(String((row.draftJson as { kind?: unknown }).kind))),
    );
    return {
      rows: all
        .slice(filter.offset, filter.offset + filter.limit)
        .map((row) => structuredClone(row)),
      total: all.length,
    };
  }

  async live(type: CmsDocumentType): Promise<CmsDocumentRow[]> {
    return [...this.state.documents.values()]
      .filter((row) => row.type === type && row.status === 'published')
      .toSorted((left, right) => (left.key < right.key ? -1 : 1))
      .map((row) => structuredClone(row));
  }

  async revisions(documentId: string): Promise<CmsRevisionRow[]> {
    return this.state.revisions
      .filter((revision) => revision.documentId === documentId)
      .toSorted((left, right) => right.version - left.version)
      .map((revision) => structuredClone(revision));
  }

  async revision(documentId: string, version: number): Promise<CmsRevisionRow | undefined> {
    const found = this.state.revisions.find(
      (revision) => revision.documentId === documentId && revision.version === version,
    );
    return found === undefined ? undefined : structuredClone(found);
  }

  async requiredVersions(documentIds: readonly string[]): Promise<Map<string, number>> {
    const required = new Map<string, number>();
    for (const revision of this.state.revisions) {
      if (!documentIds.includes(revision.documentId) || !revision.requiresAcceptance) continue;
      required.set(
        revision.documentId,
        Math.max(required.get(revision.documentId) ?? 0, revision.version),
      );
    }
    return required;
  }

  async accept(
    row: NewAcceptance,
    now: Date,
  ): Promise<{ acceptance: LegalAcceptanceRow; created: boolean }> {
    const existing = this.state.acceptances.find(
      (acceptance) =>
        acceptance.userId === row.userId &&
        acceptance.kind === row.kind &&
        acceptance.version === row.version,
    );
    if (existing !== undefined) return { acceptance: structuredClone(existing), created: false };
    const acceptance: LegalAcceptanceRow = { id: randomUUID(), ...row, acceptedAt: now };
    this.state.acceptances.push(acceptance);
    return { acceptance: structuredClone(acceptance), created: true };
  }

  async acceptancesOf(userId: string): Promise<LegalAcceptanceRow[]> {
    return this.state.acceptances
      .filter((acceptance) => acceptance.userId === userId)
      .toSorted((left, right) =>
        left.kind === right.kind ? left.version - right.version : left.kind < right.kind ? -1 : 1,
      )
      .map((acceptance) => structuredClone(acceptance));
  }

  async acceptanceCounts(
    kind: LegalDocumentKind,
  ): Promise<{ version: number; acceptances: number }[]> {
    const counts = new Map<number, number>();
    for (const acceptance of this.state.acceptances) {
      if (acceptance.kind === kind) {
        counts.set(acceptance.version, (counts.get(acceptance.version) ?? 0) + 1);
      }
    }
    return [...counts].map(([version, acceptances]) => ({ version, acceptances }));
  }

  async eraseAcceptancesOf(userId: string): Promise<number> {
    const before = this.state.acceptances.length;
    this.state.acceptances = this.state.acceptances.filter(
      (acceptance) => acceptance.userId !== userId,
    );
    return before - this.state.acceptances.length;
  }

  private must(id: string): CmsDocumentRow {
    const row = this.state.documents.get(id);
    if (row === undefined) throw new Error(`no document ${id}`);
    return row;
  }
}

/** `locale.default_language` per region, `en` globally unless told otherwise. */
export class RegionalConfigStore {
  readonly languages = new Map<string, string>();
  global = 'en';

  async get(key: string, context: { region?: string | undefined } = {}): Promise<never> {
    if (key !== 'locale.default_language') throw new Error(`unexpected config key ${key}`);
    const regional = context.region === undefined ? undefined : this.languages.get(context.region);
    return (regional ?? this.global) as never;
  }
}

export class RecordingAudit {
  readonly records: { action: string; entityId: string }[] = [];
  failNext = false;

  async record(record: { action: string; entityId: string }): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('audit write failed');
    }
    this.records.push({ action: record.action, entityId: record.entityId });
  }
}

export class RecordingAnnouncer {
  readonly changes: {
    id: string;
    type: string;
    key: string;
    action: CmsChange;
    version: number | null;
  }[] = [];
  readonly acceptances: { userId: string; kind: string; version: number }[] = [];

  async changed(
    document: { id: string; type: string; key: string },
    action: CmsChange,
    version: number | null,
  ): Promise<void> {
    this.changes.push({ id: document.id, type: document.type, key: document.key, action, version });
  }

  async accepted(acceptance: { userId: string }, kind: string, version: number): Promise<void> {
    this.acceptances.push({ userId: acceptance.userId, kind, version });
  }

  asAnnouncer(): CmsAnnouncer {
    return this as unknown as CmsAnnouncer;
  }
}
