/**
 * Fakes for P70's verification and location tests: an in-memory
 * `person_verifications` / `location_spoof_findings` store that keeps the
 * migration's two promises the service leans on — one open attempt per
 * account and kind, one finding per account per day — and a builder that
 * wires `PersonVerificationService` over it.
 */

import {
  isOpenVerificationStatus,
  type FaceCompareResult,
  type FlagKey,
  type PersonVerificationKind,
  type PersonVerificationStatus,
} from '@jeiger/contracts';
import { vi } from 'vitest';

import type { PersonVerificationRow } from '../../../src/modules/trust/verification/person-verification.entity.js';
import { PersonVerificationService } from '../../../src/modules/trust/verification/person-verification.service.js';
import {
  OpenAttemptExistsError,
  type NewPersonVerification,
  type NewSpoofFinding,
  type PersonVerificationPatch,
} from '../../../src/modules/trust/verification/person-verification.store.js';
import type { IdVerificationAdapter } from '../../../src/modules/trust/verification/providers/id-verification.js';
import { FakeConfig } from '../identity/support/fakes.js';

export const USER = '11111111-2222-4333-8444-555555555555';
export const OTHER = '22222222-3333-4444-8555-666666666666';
export const REVIEWER = '33333333-4444-4555-8666-777777777777';
export const SELFIE = '44444444-5555-4666-8777-888888888888';
export const PHOTO_1 = '55555555-6666-4777-8888-999999999999';

let sequence = 0;
const nextId = (): string => `aaaaaaaa-0000-4000-8000-${String(++sequence).padStart(12, '0')}`;

export class InMemoryVerificationStore {
  readonly rows: PersonVerificationRow[] = [];
  readonly findings: (NewSpoofFinding & { id: string; caseId: string | null })[] = [];

  async insert(input: NewPersonVerification): Promise<PersonVerificationRow> {
    if (
      this.rows.some(
        (row) =>
          row.userId === input.userId &&
          row.kind === input.kind &&
          isOpenVerificationStatus(row.status),
      )
    ) {
      throw new OpenAttemptExistsError();
    }
    const now = new Date();
    const row: PersonVerificationRow = {
      id: input.id ?? nextId(),
      userId: input.userId,
      kind: input.kind,
      status: input.status,
      provider: input.provider,
      selfieMediaId: input.selfieMediaId ?? null,
      providerSessionId: input.providerSessionId ?? null,
      compareScore: null,
      underageSuspected: false,
      signals: input.signals ?? [],
      documentType: input.documentType ?? null,
      documentCountry: null,
      rejectionCode: null,
      note: null,
      decidedBy: null,
      decidedAt: null,
      revokedAt: null,
      revokedBy: null,
      caseId: null,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.push(row);
    return { ...row };
  }

  /** Seed a row directly, with any status and instant. */
  seed(
    partial: Partial<PersonVerificationRow> & {
      kind: PersonVerificationKind;
      status: PersonVerificationStatus;
    },
  ): PersonVerificationRow {
    const now = new Date();
    const row: PersonVerificationRow = {
      id: nextId(),
      userId: USER,
      provider: partial.kind === 'photo' ? 'none' : 'veriff',
      selfieMediaId: partial.kind === 'photo' ? SELFIE : null,
      providerSessionId: partial.kind === 'id' ? `session-${sequence}` : null,
      compareScore: null,
      underageSuspected: false,
      signals: [],
      documentType: null,
      documentCountry: null,
      rejectionCode: null,
      note: null,
      decidedBy: null,
      decidedAt: isOpenVerificationStatus(partial.status) ? null : now,
      revokedAt: null,
      revokedBy: null,
      caseId: null,
      createdAt: now,
      updatedAt: now,
      ...partial,
    };
    this.rows.push(row);
    return row;
  }

  async findById(id: string): Promise<PersonVerificationRow | null> {
    const row = this.rows.find((candidate) => candidate.id === id);
    return row === undefined ? null : { ...row };
  }

  async lockById(id: string): Promise<PersonVerificationRow | null> {
    return this.findById(id);
  }

  async lockBySession(provider: string, sessionId: string): Promise<PersonVerificationRow | null> {
    const row = this.rows.find(
      (candidate) => candidate.provider === provider && candidate.providerSessionId === sessionId,
    );
    return row === undefined ? null : { ...row };
  }

  async lockApproved(
    userId: string,
    kind: PersonVerificationKind,
  ): Promise<PersonVerificationRow | null> {
    const row = this.rows.find(
      (candidate) =>
        candidate.userId === userId && candidate.kind === kind && candidate.status === 'approved',
    );
    return row === undefined ? null : { ...row };
  }

  async update(id: string, patch: PersonVerificationPatch): Promise<void> {
    const row = this.rows.find((candidate) => candidate.id === id);
    if (row !== undefined) Object.assign(row, patch, { updatedAt: new Date() });
  }

  async history(userId: string, kind: PersonVerificationKind): Promise<PersonVerificationRow[]> {
    return this.rows
      .filter((row) => row.userId === userId && row.kind === kind)
      .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((row) => structuredClone(row));
  }

  async forUser(userId: string): Promise<PersonVerificationRow[]> {
    return this.rows.filter((row) => row.userId === userId).map((row) => structuredClone(row));
  }

  async queue(filter: {
    statuses: readonly PersonVerificationStatus[];
    kind?: PersonVerificationKind | undefined;
    underage?: boolean | undefined;
    limit: number;
    offset: number;
  }): Promise<{ items: PersonVerificationRow[]; total: number }> {
    const matching = this.rows
      .filter((row) => filter.statuses.includes(row.status))
      .filter((row) => filter.kind === undefined || row.kind === filter.kind)
      .filter((row) => filter.underage === undefined || row.underageSuspected === filter.underage)
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return {
      items: matching.slice(filter.offset, filter.offset + filter.limit),
      total: matching.length,
    };
  }

  async openCounts(): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const row of this.rows) {
      if (isOpenVerificationStatus(row.status)) counts[row.status] = (counts[row.status] ?? 0) + 1;
    }
    return counts;
  }

  async insertFinding(input: NewSpoofFinding): Promise<string | null> {
    if (this.findings.some((f) => f.userId === input.userId && f.findingDay === input.findingDay)) {
      return null;
    }
    const id = nextId();
    this.findings.push({ ...input, id, caseId: null });
    return id;
  }

  async attachFindingCase(findingId: string, caseId: string): Promise<void> {
    const finding = this.findings.find((f) => f.id === findingId);
    if (finding !== undefined) finding.caseId = caseId;
  }
}

export interface BuildOptions {
  readonly flags?: Partial<Record<FlagKey, boolean>>;
  readonly config?: FakeConfig;
  readonly compare?: FaceCompareResult;
  readonly selfie?: { ownerType: string; ownerId: string; kind: string; status: string } | null;
  readonly heldBadges?: Set<string>;
  readonly adapter?: IdVerificationAdapter | null;
  readonly queueFails?: boolean;
}

/** `PersonVerificationService` over in-memory fakes, with every collaborator exposed. */
export function buildVerification(options: BuildOptions = {}) {
  const store = new InMemoryVerificationStore();
  const config = options.config ?? new FakeConfig();
  const flags = {
    isOn: vi.fn(async (key: FlagKey) => options.flags?.[key] ?? true),
  };
  const notifications = { trigger: vi.fn(async () => ({ notificationId: 'n', enqueued: 1 })) };
  const queues = {
    add: vi.fn(async () => {
      if (options.queueFails === true) throw new Error('redis is down');
      return {};
    }),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const held = options.heldBadges ?? new Set<string>();
  const badges = {
    setVerified: vi.fn(async (input: { badgeKey: string; verified: boolean }) => {
      if (input.verified) held.add(input.badgeKey);
      else held.delete(input.badgeKey);
      return input.verified ? 'granted' : 'revoked';
    }),
    holds: vi.fn(async (_userId: string, badgeKey: string) => held.has(badgeKey)),
  };
  const detections = {
    open: vi.fn(async () => ({ caseId: 'cccccccc-0000-4000-8000-000000000001', opened: true })),
  };
  const selfie =
    options.selfie === undefined
      ? { id: SELFIE, ownerType: 'verification', ownerId: USER, kind: 'image', status: 'approved' }
      : options.selfie === null
        ? null
        : { id: SELFIE, ...options.selfie };
  const media = {
    describe: vi.fn(async () => selfie),
    reviewUrls: vi.fn(
      async (ids: readonly string[]) => new Map(ids.map((id) => [id, `https://signed/${id}`])),
    ),
  };
  const lookup = { profileMediaIds: vi.fn(async () => [PHOTO_1]) };
  const faceCompare = {
    providerName: vi.fn(async () => 'none' as const),
    compare: vi.fn(async () => options.compare ?? ({ available: false } as const)),
  };
  const idProviders = {
    usable: vi.fn(() => (options.adapter === undefined ? null : options.adapter)),
  };
  const dataSource = { transaction: async <T>(work: (manager: unknown) => Promise<T>) => work({}) };
  const funnel = { record: vi.fn(async () => undefined) };

  const service = new PersonVerificationService(
    dataSource as never,
    store as never,
    config as never,
    flags as never,
    notifications as never,
    queues as never,
    audit as never,
    faceCompare as never,
    idProviders as never,
    badges as never,
    detections as never,
    media as never,
    lookup as never,
    funnel as never,
  );
  return {
    service,
    funnel,
    store,
    config,
    flags,
    notifications,
    queues,
    audit,
    badges,
    held,
    detections,
    media,
    faceCompare,
    idProviders,
  };
}

export const actor = (country?: string) => ({
  userId: USER,
  entitlement: {
    userId: USER,
    audience: 'consumer' as const,
    ...(country === undefined ? {} : { country }),
  },
});
