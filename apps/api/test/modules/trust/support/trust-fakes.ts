/* oxlint-disable no-await-in-loop -- these are in-memory fakes whose methods
   are `async` only because the real stores are. The loops await nothing that
   touches a socket, so `Promise.all` would buy nothing and would make the
   ordering the tests assert on nondeterministic. */
/**
 * In-memory stand-ins for everything `modules/trust` reaches outside itself.
 *
 * The arrangement `test/modules/social/support/social-fakes.ts` established, and
 * for its reason: every dependency this module has *is* a narrow surface in
 * production — `ConfigStore`'s typed `get`, `RbacService.can`, `CatalogService.items`,
 * `AuditService.record`, `EventBusPublisher.publish`,
 * `NotificationsService.trigger` — which is what makes each of these a few
 * lines rather than a Testcontainers boot. The integration suite covers the SQL;
 * these cover the rules.
 *
 * `FakeConfigStore` is re-exported from the business fakes rather than
 * reimplemented, so a test that passes here is asserting the behaviour the
 * **real catalogue defaults** produce — including the two `trust.*` keys whose
 * default is `null`.
 *
 * `FakeRbac` is the most load-bearing of them. Moderator role separation is a
 * property of *permissions*, and the whole of what the production code does is
 * ask `RbacService.can(userId, permission)`. So the fake is seeded from
 * `roleDefinition(...)?.permissions` — the real catalogue — rather than from a
 * hand-written list, and a test that grants `content_moderator` is asserting
 * against the grant §38 actually describes.
 */

import { roleDefinition, type CaseActionRecord, type PermissionKey } from '@jeiger/contracts';

import type { CaseRow } from '../../../../src/modules/trust/entities/case.entity.js';
import type { ReportRow } from '../../../../src/modules/trust/entities/report.entity.js';
import type { UserRestrictionRow } from '../../../../src/modules/trust/entities/user-restriction.entity.js';

export { fakeConfig, FakeConfigStore } from '../../business/support/fakes.js';

export const ALICE = 'aaaaaaaa-3333-4333-8333-333333333333';
export const BOB = 'bbbbbbbb-3333-4333-8333-333333333333';
export const CAROL = 'cccccccc-3333-4333-8333-333333333333';
export const MODERATOR = 'dddddddd-3333-4333-8333-333333333333';
export const PHOTO = 'eeeeeeee-3333-4333-8333-333333333333';
export const CASE_ID = 'ffffffff-3333-4333-8333-333333333333';

/** A `DataSource` whose `transaction` just runs the callback. */
export const fakeDataSource = () =>
  ({
    transaction: async <T>(work: (manager: unknown) => Promise<T> | T): Promise<T> => work({}),
  }) as never;

/*
 * ---------------------------------------------------------------------------
 * RBAC — the whole of moderator role separation
 * ---------------------------------------------------------------------------
 */

export class FakeRbac {
  /** userId → the permissions they hold at every scope. */
  private readonly held = new Map<string, Set<string>>();

  /** Grant a catalogued role's real permission list. */
  grantRole(userId: string, roleKey: string): this {
    const permissions = roleDefinition(roleKey)?.permissions;
    if (permissions === undefined) throw new Error(`No such role: ${roleKey}`);
    const set = this.held.get(userId) ?? new Set<string>();
    for (const permission of permissions) set.add(permission);
    this.held.set(userId, set);
    return this;
  }

  /** Grant one permission, for the rare test that is about a permission. */
  grant(userId: string, permission: PermissionKey): this {
    const set = this.held.get(userId) ?? new Set<string>();
    set.add(permission);
    this.held.set(userId, set);
    return this;
  }

  async can(userId: string, permission: PermissionKey): Promise<boolean> {
    return this.held.get(userId)?.has(permission) ?? false;
  }
}

export const fakeRbac = (): FakeRbac => new FakeRbac();

/*
 * ---------------------------------------------------------------------------
 * Audit, events, notifications
 * ---------------------------------------------------------------------------
 */

export interface AuditRecorded {
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
  /** Whether the caller passed its transaction — the property that matters. */
  inTransaction: boolean;
}

export class FakeAudit {
  readonly rows: AuditRecorded[] = [];

  async record(record: Omit<AuditRecorded, 'inTransaction'>, manager?: unknown): Promise<void> {
    this.rows.push({ ...record, inTransaction: manager !== undefined });
  }

  actions(): string[] {
    return this.rows.map((row) => row.action);
  }
}

export class FakeTrustEvents {
  readonly published: Record<string, unknown>[] = [];
  /** Set to make `action` report a failed publish, as an unreachable bus would. */
  deliver = true;

  async action(event: Record<string, unknown>): Promise<boolean> {
    this.published.push(event);
    return this.deliver;
  }
}

export class FakeNotifications {
  readonly triggered: { templateKey: string; recipients: unknown[] }[] = [];

  async trigger(trigger: { templateKey: string; recipients: readonly unknown[] }): Promise<{
    notificationId: string;
    enqueued: number;
  }> {
    this.triggered.push({ templateKey: trigger.templateKey, recipients: [...trigger.recipients] });
    return { notificationId: 'n1', enqueued: trigger.recipients.length };
  }
}

/*
 * ---------------------------------------------------------------------------
 * The `report_reasons` catalogue
 * ---------------------------------------------------------------------------
 */

export interface FakeCatalogItem {
  key: string;
  label: string;
  description?: string | null;
  position?: number;
  metadata?: Record<string, unknown>;
}

export class FakeCatalog {
  constructor(private published: FakeCatalogItem[] = []) {}

  set(items: FakeCatalogItem[]): void {
    this.published = items;
  }

  async items(): Promise<unknown[]> {
    return this.published.map((item, index) => ({
      key: item.key,
      label: item.label,
      description: item.description ?? null,
      position: item.position ?? index,
      metadata: item.metadata ?? {},
    }));
  }
}

/*
 * ---------------------------------------------------------------------------
 * Stores
 * ---------------------------------------------------------------------------
 */

export function caseRow(overrides: Partial<CaseRow> = {}): CaseRow {
  return {
    id: CASE_ID,
    entityType: 'media',
    entityId: PHOTO,
    reporterId: BOB,
    reasonId: 'nudity',
    priority: 'normal',
    assigneeId: null,
    status: 'open',
    queue: 'content',
    tier: 1,
    reportCount: 1,
    evidenceJson: [],
    actionsJson: [],
    notes: [],
    appealStatus: 'none',
    appealReason: null,
    appealCount: 0,
    appealedAt: null,
    resolvedAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  } as CaseRow;
}

/**
 * An in-memory `cases` table.
 *
 * `openOrAttach` reproduces the *partial unique index* rather than the race the
 * real one resolves — a fake cannot have two concurrent inserts, and the race is
 * the integration suite's. What it does reproduce is the semantics that matter
 * to the service: one open case per entity, a closed one does not block a new
 * one, and appends never rewrite.
 */
export class FakeCaseStore {
  readonly rows = new Map<string, CaseRow>();
  private next = 0;

  seed(row: CaseRow): CaseRow {
    this.rows.set(row.id, row);
    return row;
  }

  async findById(id: string): Promise<CaseRow | null> {
    return this.rows.get(id) ?? null;
  }

  async findOpenFor(entityType: string, entityId: string): Promise<CaseRow | null> {
    for (const row of this.rows.values()) {
      if (
        row.entityType === entityType &&
        row.entityId === entityId &&
        row.status !== 'actioned' &&
        row.status !== 'dismissed'
      ) {
        return row;
      }
    }
    return null;
  }

  async openOrAttach(input: {
    entityType: string;
    entityId: string;
    reporterId: string | null;
    reasonId: string | null;
    priority: string;
    queue: string;
    tier: number;
  }): Promise<CaseRow> {
    const existing = await this.findOpenFor(input.entityType, input.entityId);
    if (existing !== null) return existing;

    this.next += 1;
    const row = caseRow({
      id: `case-${this.next}`,
      entityType: input.entityType as CaseRow['entityType'],
      entityId: input.entityId,
      reporterId: input.reporterId,
      reasonId: input.reasonId,
      priority: input.priority as CaseRow['priority'],
      queue: input.queue as CaseRow['queue'],
      tier: input.tier,
      reportCount: 0,
    });
    this.rows.set(row.id, row);
    return row;
  }

  async recordReport(id: string, priority: CaseRow['priority']): Promise<CaseRow | null> {
    const row = this.rows.get(id);
    if (row === undefined) return null;
    row.reportCount += 1;
    const rank = { urgent: 3, high: 2, normal: 1, low: 0 } as const;
    if (rank[priority] > rank[row.priority]) row.priority = priority;
    return row;
  }

  async route(
    id: string,
    routing: { queue: CaseRow['queue']; priority: CaseRow['priority']; tier: number },
  ): Promise<void> {
    const row = this.rows.get(id);
    if (row === undefined) return;
    Object.assign(row, routing);
  }

  async setStatus(
    id: string,
    status: CaseRow['status'],
    _manager?: unknown,
    assigneeId?: string | null,
  ): Promise<void> {
    const row = this.rows.get(id);
    if (row === undefined) return;
    row.status = status;
    row.resolvedAt = status === 'actioned' || status === 'dismissed' ? new Date() : null;
    if (assigneeId !== undefined) row.assigneeId = assigneeId;
  }

  async escalate(id: string, tier: number): Promise<void> {
    const row = this.rows.get(id);
    if (row === undefined) return;
    row.tier = tier;
    row.status = 'escalated';
    row.assigneeId = null;
  }

  async assign(id: string, assigneeId: string | null): Promise<void> {
    const row = this.rows.get(id);
    if (row === undefined) return;
    row.assigneeId = assigneeId;
    row.status = assigneeId === null ? 'open' : 'in_review';
  }

  async appendAction(id: string, action: CaseActionRecord): Promise<void> {
    this.rows.get(id)?.actionsJson.push(action);
  }

  async appendNote(id: string, note: CaseRow['notes'][number]): Promise<void> {
    this.rows.get(id)?.notes.push(note);
  }

  async appendEvidence(id: string, evidence: CaseRow['evidenceJson']): Promise<void> {
    this.rows.get(id)?.evidenceJson.push(...evidence);
  }

  async evidenceCount(id: string): Promise<number> {
    return this.rows.get(id)?.evidenceJson.length ?? 0;
  }

  async markActionsDelivered(id: string, ats: readonly string[]): Promise<void> {
    const row = this.rows.get(id);
    if (row === undefined) return;
    for (const action of row.actionsJson) {
      if (ats.includes(action.at)) (action as { delivered: boolean }).delivered = true;
    }
  }

  async setAppeal(
    id: string,
    fields: {
      appealStatus: CaseRow['appealStatus'];
      appealReason?: string | null;
      appealedAt?: Date | null;
      bumpCount?: boolean;
    },
  ): Promise<void> {
    const row = this.rows.get(id);
    if (row === undefined) return;
    row.appealStatus = fields.appealStatus;
    if (fields.appealReason !== undefined) row.appealReason = fields.appealReason;
    if (fields.appealedAt !== undefined) row.appealedAt = fields.appealedAt;
    if (fields.bumpCount === true) row.appealCount += 1;
  }

  async list(query: {
    queues: readonly string[];
    includeClosed: boolean;
    limit: number;
    offset: number;
  }): Promise<{ items: CaseRow[]; total: number }> {
    if (query.queues.length === 0) return { items: [], total: 0 };
    const items = [...this.rows.values()].filter(
      (row) =>
        query.queues.includes(row.queue) &&
        (query.includeClosed || (row.status !== 'actioned' && row.status !== 'dismissed')),
    );
    return { items: items.slice(query.offset, query.offset + query.limit), total: items.length };
  }

  async historyFor(entityType: string, entityId: string): Promise<CaseRow[]> {
    return [...this.rows.values()].filter(
      (row) => row.entityType === entityType && row.entityId === entityId,
    );
  }

  async listAppeals(): Promise<[CaseRow[], number]> {
    const items = [...this.rows.values()].filter(
      (row) => row.appealStatus === 'requested' || row.appealStatus === 'under_review',
    );
    return [items, items.length];
  }
}

export class FakeReportStore {
  readonly rows: ReportRow[] = [];

  async file(input: {
    caseId: string;
    reporterId: string;
    entityType: string;
    entityId: string;
    reason: string;
    note: string | null;
  }): Promise<{ row: ReportRow; isNew: boolean }> {
    const existing = this.rows.find(
      (row) =>
        row.reporterId === input.reporterId &&
        row.entityType === input.entityType &&
        row.entityId === input.entityId,
    );
    if (existing !== undefined) {
      existing.reason = input.reason;
      existing.note = input.note;
      existing.caseId = input.caseId;
      existing.state = 'open';
      return { row: existing, isNew: false };
    }

    const row = {
      id: `report-${this.rows.length + 1}`,
      caseId: input.caseId,
      reporterId: input.reporterId,
      entityType: input.entityType,
      entityId: input.entityId,
      reason: input.reason,
      note: input.note,
      state: 'open',
      createdAt: new Date(),
      updatedAt: new Date(),
    } as ReportRow;
    this.rows.push(row);
    return { row, isNew: true };
  }

  async countBy(reporterId: string): Promise<number> {
    return this.rows.filter((row) => row.reporterId === reporterId).length;
  }

  async listBy(reporterId: string): Promise<[ReportRow[], number]> {
    const items = this.rows.filter((row) => row.reporterId === reporterId);
    return [items, items.length];
  }

  async listForCase(caseId: string): Promise<ReportRow[]> {
    return this.rows.filter((row) => row.caseId === caseId);
  }

  async listAbout(entityType: string, entityId: string): Promise<ReportRow[]> {
    return this.rows.filter((row) => row.entityType === entityType && row.entityId === entityId);
  }

  async closeForCase(caseId: string, state: ReportRow['state']): Promise<void> {
    for (const row of this.rows) if (row.caseId === caseId) row.state = state;
  }

  async deleteBy(reporterId: string): Promise<number> {
    const before = this.rows.length;
    for (let index = this.rows.length - 1; index >= 0; index -= 1) {
      if (this.rows[index]?.reporterId === reporterId) this.rows.splice(index, 1);
    }
    return before - this.rows.length;
  }
}

export class FakeRestrictionStore {
  readonly rows: UserRestrictionRow[] = [];
  /** Set to make every read throw, as an unreachable database would. */
  broken = false;

  async liveKinds(userId: string): Promise<UserRestrictionRow['kind'][]> {
    if (this.broken) throw new Error('database unavailable');
    return this.live(userId).map((row) => row.kind);
  }

  async listLive(userId: string): Promise<UserRestrictionRow[]> {
    return this.live(userId);
  }

  async listAll(userId: string): Promise<UserRestrictionRow[]> {
    return this.rows.filter((row) => row.userId === userId);
  }

  async impose(input: {
    userId: string;
    kind: UserRestrictionRow['kind'];
    caseId: string | null;
    reason: string;
    imposedBy: string | null;
    expiresAt: Date | null;
  }): Promise<void> {
    const existing = this.live(input.userId).find((row) => row.kind === input.kind);
    if (existing !== undefined) {
      existing.reason = input.reason;
      existing.expiresAt =
        existing.expiresAt === null || input.expiresAt === null
          ? null
          : new Date(Math.max(existing.expiresAt.getTime(), input.expiresAt.getTime()));
      return;
    }
    this.rows.push({
      id: `restriction-${this.rows.length + 1}`,
      userId: input.userId,
      kind: input.kind,
      caseId: input.caseId,
      reason: input.reason,
      imposedBy: input.imposedBy,
      expiresAt: input.expiresAt,
      liftedAt: null,
      liftedBy: null,
      createdAt: new Date(),
    } as UserRestrictionRow);
  }

  async lift(
    userId: string,
    kind: UserRestrictionRow['kind'],
    liftedBy: string | null,
  ): Promise<boolean> {
    const row = this.live(userId).find((entry) => entry.kind === kind);
    if (row === undefined) return false;
    row.liftedAt = new Date();
    row.liftedBy = liftedBy;
    return true;
  }

  async deleteFor(userId: string): Promise<number> {
    const before = this.rows.length;
    for (let index = this.rows.length - 1; index >= 0; index -= 1) {
      if (this.rows[index]?.userId === userId) this.rows.splice(index, 1);
    }
    return before - this.rows.length;
  }

  private live(userId: string): UserRestrictionRow[] {
    const now = Date.now();
    return this.rows.filter(
      (row) =>
        row.userId === userId &&
        row.liftedAt === null &&
        (row.expiresAt === null || row.expiresAt.getTime() > now),
    );
  }
}
