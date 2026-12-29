/**
 * In-memory stand-ins for everything `modules/business` reaches outside itself.
 *
 * The arrangement `test/modules/profile/support/fakes.ts` established, and for
 * the same reason: every dependency this module has *is* a narrow port in
 * production — `ConfigStore`'s typed `get`, `CategoryService.get`,
 * `AttributeService.tree`, `LocationService.ancestors`,
 * `ModeEligibilityRegistry.eligible`, `RbacService.grant` — which is what makes
 * each of these a few lines rather than a Testcontainers boot. The integration
 * suite covers the SQL; these cover the rules.
 *
 * `FakeConfigStore` resolves from the **real catalogue defaults**, so a test
 * that passes is asserting the behaviour ADR-026's working defaults actually
 * produce. A fake that restated `hot_and_new_days: 90` would keep passing after
 * somebody changed the catalogue.
 */

import { configKey, type ConfigKey } from '@jeiger/contracts';

import type { BusinessRow } from '../../../../src/modules/business/entities/business.entity.js';
import type { BusinessCategoryRow } from '../../../../src/modules/business/entities/business-category.entity.js';
import type { BusinessClosureRow } from '../../../../src/modules/business/entities/business-closure.entity.js';
import type { BusinessReportRow } from '../../../../src/modules/business/entities/business-report.entity.js';
import type { BusinessSubmissionRow } from '../../../../src/modules/business/entities/business-submission.entity.js';
import type { VerificationRow } from '../../../../src/modules/business/entities/verification.entity.js';

export const OWNER = '11111111-2222-4333-8444-555555555555';
export const CLAIMANT = '22222222-2222-4333-8444-555555555555';
export const ADMIN = '33333333-2222-4333-8444-555555555555';
export const BUSINESS = '44444444-2222-4333-8444-555555555555';
export const OTHER_BUSINESS = '55555555-2222-4333-8444-555555555555';
export const RESTAURANT = '66666666-2222-4333-8444-555555555555';
export const DENTIST = '77777777-2222-4333-8444-555555555555';
export const LOCATION = '88888888-2222-4333-8444-555555555555';
export const ATTRIBUTE = '99999999-2222-4333-8444-555555555555';

/*
 * ---------------------------------------------------------------------------
 * Config
 * ---------------------------------------------------------------------------
 */

export class FakeConfigStore {
  constructor(private readonly overrides: Partial<Record<ConfigKey, unknown>> = {}) {}

  set(key: ConfigKey, value: unknown): void {
    (this.overrides as Record<string, unknown>)[key] = value;
  }

  async get(key: ConfigKey): Promise<unknown> {
    if (key in this.overrides) return (this.overrides as Record<string, unknown>)[key];

    const definition = configKey(key);
    if (definition?.default === undefined) {
      throw new Error(`No default for ${key}; the test must supply one.`);
    }
    return definition.default;
  }
}

export const fakeConfig = (overrides: Partial<Record<ConfigKey, unknown>> = {}) =>
  new FakeConfigStore(overrides) as never;

/*
 * ---------------------------------------------------------------------------
 * The store
 * ---------------------------------------------------------------------------
 */

/** A listing with the defaults a fresh row has, overridable per test. */
export function businessRow(overrides: Partial<BusinessRow> = {}): BusinessRow {
  return {
    id: BUSINESS,
    slug: 'joes-bakery',
    name: "Joe's Bakery",
    description: null,
    specialties: [],
    history: null,
    meetTheOwner: null,
    address: null,
    geom: null,
    locationId: null,
    phone: null,
    website: null,
    email: null,
    priceLevel: null,
    yearsInBusiness: null,
    highlights: [],
    hours: {},
    timezone: null,
    holidayTemplateId: null,
    venueCapable: false,
    venueCapacity: null,
    venuePricing: null,
    venueAvailability: null,
    status: 'published',
    ownerUserId: null,
    claimedAt: null,
    verifiedAt: null,
    licenseVerifiedAt: null,
    createdAt: new Date('2026-06-01T00:00:00Z'),
    updatedAt: new Date('2026-06-01T00:00:00Z'),
    ...overrides,
  } as BusinessRow;
}

/**
 * A `BusinessStore` that is a set of `Map`s.
 *
 * Only the methods the services under test call, which is the point of a fake
 * over a mock: adding a method here means a service started needing it, and
 * that is a change worth noticing in review.
 */
export class FakeBusinessStore {
  readonly businesses = new Map<string, BusinessRow>();
  readonly categories = new Map<string, BusinessCategoryRow[]>();
  readonly attributes = new Map<string, { attributeId: string; value: unknown }[]>();
  readonly submissions = new Map<string, BusinessSubmissionRow>();
  readonly reports = new Map<string, BusinessReportRow>();
  readonly verifications = new Map<string, VerificationRow>();
  readonly closures = new Map<string, BusinessClosureRow>();
  readonly pins = new Map<string, { latitude: number; longitude: number } | null>();
  /** Every listing the duplicate-detection candidate query would return. */
  duplicateRows: {
    id: string;
    name: string;
    coordinates: unknown;
    phone: string | null;
    /** Defaults to `published`; TASK-266 tests a `pending` one. */
    status?: string;
  }[] = [];
  /** Venue-search hits, before eligibility filters them. */
  venueRows: Record<string, unknown>[] = [];

  private sequence = 0;

  private nextId(prefix: string): string {
    this.sequence += 1;
    return `${prefix}-${String(this.sequence).padStart(4, '0')}`;
  }

  /* ------------------------------------------------------------- listings */

  put(row: BusinessRow): BusinessRow {
    this.businesses.set(row.id, row);
    return row;
  }

  async findById(id: string): Promise<BusinessRow | undefined> {
    return this.businesses.get(id);
  }

  async findBySlug(slug: string): Promise<BusinessRow | undefined> {
    return [...this.businesses.values()].find((row) => row.slug === slug);
  }

  async slugTaken(slug: string, exceptId?: string): Promise<boolean> {
    return [...this.businesses.values()].some((row) => row.slug === slug && row.id !== exceptId);
  }

  async coordinatesOf(id: string): Promise<{ latitude: number; longitude: number } | null> {
    return this.pins.get(id) ?? null;
  }

  /* ------------------------------------------- P21's batch reads and walk */

  async findManyWithPins(
    ids: readonly string[],
  ): Promise<
    Map<string, { row: BusinessRow; coordinates: { latitude: number; longitude: number } | null }>
  > {
    const found = new Map<
      string,
      { row: BusinessRow; coordinates: { latitude: number; longitude: number } | null }
    >();
    for (const id of ids) {
      const row = this.businesses.get(id);
      if (row !== undefined) found.set(id, { row, coordinates: this.pins.get(id) ?? null });
    }
    return found;
  }

  async categoriesForMany(businessIds: readonly string[]): Promise<BusinessCategoryRow[]> {
    return businessIds.flatMap((id) => this.categories.get(id) ?? []);
  }

  async attributesForMany(
    businessIds: readonly string[],
  ): Promise<{ businessId: string; attributeId: string; value: unknown }[]> {
    return businessIds.flatMap((id) =>
      (this.attributes.get(id) ?? []).map((answer) => Object.assign({ businessId: id }, answer)),
    );
  }

  /** Ordered by id, as the keyset walk is — a stable order is what the sweep needs. */
  async scanIds(after: string | null, limit: number): Promise<string[]> {
    const all = [...this.businesses.keys()].toSorted();
    const start = after === null ? 0 : all.findIndex((id) => id > after);
    return start === -1 ? [] : all.slice(start, start + limit);
  }

  async setCoordinates(
    id: string,
    coordinates: { latitude: number; longitude: number } | null,
  ): Promise<void> {
    this.pins.set(id, coordinates);
  }

  async insert(
    row: Partial<BusinessRow> & { slug: string; name: string },
    coordinates: { latitude: number; longitude: number } | null,
  ): Promise<BusinessRow> {
    const created = businessRow({ ...row, id: this.nextId('business') });
    this.businesses.set(created.id, created);
    this.pins.set(created.id, coordinates);
    return created;
  }

  async update(id: string, patch: Partial<BusinessRow>): Promise<BusinessRow | undefined> {
    const existing = this.businesses.get(id);
    if (existing === undefined) return undefined;
    const updated = { ...existing, ...patch, updatedAt: new Date() };
    this.businesses.set(id, updated);
    return updated;
  }

  async list(): Promise<{ items: BusinessRow[]; total: number }> {
    const items = [...this.businesses.values()];
    return { items, total: items.length };
  }

  /* ----------------------------------------------------------- categories */

  async categoryIdsOf(businessId: string): Promise<string[]> {
    return (this.categories.get(businessId) ?? []).map((row) => row.categoryId);
  }

  /** Counted, so a test can hold the subject guard to one read. */
  subjectReads = 0;

  async subjectOf(
    businessId: string,
  ): Promise<{ ownerUserId: string | null; categoryIds: string[] } | undefined> {
    this.subjectReads += 1;
    const row = this.businesses.get(businessId);
    if (row === undefined) return undefined;
    return { ownerUserId: row.ownerUserId, categoryIds: await this.categoryIdsOf(businessId) };
  }

  async categoriesOf(businessId: string): Promise<BusinessCategoryRow[]> {
    return this.categories.get(businessId) ?? [];
  }

  async setCategories(
    businessId: string,
    categories: readonly { categoryId: string; isPrimary: boolean }[],
  ): Promise<void> {
    this.categories.set(
      businessId,
      categories.map((category) => ({ businessId, ...category }) as BusinessCategoryRow),
    );
  }

  /* ----------------------------------------------------------- attributes */

  async attributesOf(businessId: string): Promise<{ attributeId: string; value: unknown }[]> {
    return this.attributes.get(businessId) ?? [];
  }

  async putAttribute(businessId: string, attributeId: string, value: unknown): Promise<void> {
    const held = (this.attributes.get(businessId) ?? []).filter(
      (row) => row.attributeId !== attributeId,
    );
    this.attributes.set(businessId, [...held, { attributeId, value }]);
  }

  async deleteAttribute(businessId: string, attributeId: string): Promise<boolean> {
    const held = this.attributes.get(businessId) ?? [];
    const kept = held.filter((row) => row.attributeId !== attributeId);
    this.attributes.set(businessId, kept);
    return kept.length !== held.length;
  }

  async countAttributes(businessId: string): Promise<number> {
    return (this.attributes.get(businessId) ?? []).length;
  }

  /* ---------------------------------------------------------------- hours */

  readonly specialHours = new Map<string, Map<string, unknown>>();

  async specialHoursOf(businessId: string): Promise<unknown[]> {
    return [...(this.specialHours.get(businessId)?.values() ?? [])];
  }

  async putSpecialHours(
    businessId: string,
    row: { date: string; closed: boolean; intervals: unknown[]; label: string | null },
  ): Promise<void> {
    const dates = this.specialHours.get(businessId) ?? new Map<string, unknown>();
    dates.set(row.date, row);
    this.specialHours.set(businessId, dates);
  }

  async deleteSpecialHours(businessId: string, date: string): Promise<boolean> {
    return this.specialHours.get(businessId)?.delete(date) ?? false;
  }

  async approvedClosuresOf(
    businessId: string,
  ): Promise<{ kind: 'temporary' | 'permanent'; startsOn: string; endsOn: string | null }[]> {
    return [...this.closures.values()]
      .filter((row) => row.businessId === businessId && row.status === 'approved')
      .map((row) => ({ kind: row.kind, startsOn: row.startsOn, endsOn: row.endsOn }));
  }

  async templateDates(): Promise<[]> {
    return [];
  }

  async findTemplate(): Promise<undefined> {
    return undefined;
  }

  async insertClosure(
    row: Partial<BusinessClosureRow> & { businessId: string },
  ): Promise<BusinessClosureRow> {
    const created = {
      id: this.nextId('closure'),
      status: 'requested',
      endsOn: null,
      reason: null,
      requestedBy: null,
      decidedBy: null,
      decidedAt: null,
      reopenRequestedAt: null,
      reopenRequestedBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...row,
    } as BusinessClosureRow;
    this.closures.set(created.id, created);
    return created;
  }

  async findClosure(id: string): Promise<BusinessClosureRow | undefined> {
    return this.closures.get(id);
  }

  async updateClosure(
    id: string,
    patch: Partial<BusinessClosureRow>,
  ): Promise<BusinessClosureRow | undefined> {
    const existing = this.closures.get(id);
    if (existing === undefined) return undefined;
    const updated = { ...existing, ...patch } as BusinessClosureRow;
    this.closures.set(id, updated);
    return updated;
  }

  /* ---------------------------------------------------------- submissions */

  async insertSubmission(
    row: Partial<BusinessSubmissionRow> & { kind: string; payload: unknown },
  ): Promise<BusinessSubmissionRow> {
    const created = {
      id: this.nextId('submission'),
      businessId: null,
      submittedBy: null,
      status: 'pending',
      duplicateOfId: null,
      duplicateScore: null,
      outcome: null,
      decisionNote: null,
      decidedBy: null,
      decidedAt: null,
      contactEmail: null,
      verifyTokenHash: null,
      verifyExpiresAt: null,
      emailVerifiedAt: null,
      approvalHeldAt: null,
      approvalHeldBy: null,
      approvalHeldDecision: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...row,
    } as BusinessSubmissionRow;
    this.submissions.set(created.id, created);
    return created;
  }

  async findSubmission(id: string): Promise<BusinessSubmissionRow | undefined> {
    return this.submissions.get(id);
  }

  async findSubmissionByTokenHash(hash: string): Promise<BusinessSubmissionRow | undefined> {
    return [...this.submissions.values()].find((row) => row.verifyTokenHash === hash);
  }

  async updateSubmission(
    id: string,
    patch: Partial<BusinessSubmissionRow>,
  ): Promise<BusinessSubmissionRow | undefined> {
    const existing = this.submissions.get(id);
    if (existing === undefined) return undefined;
    const updated = { ...existing, ...patch, updatedAt: new Date() } as BusinessSubmissionRow;
    this.submissions.set(id, updated);
    return updated;
  }

  async listSubmissions(): Promise<{ items: BusinessSubmissionRow[]; total: number }> {
    const items = [...this.submissions.values()];
    return { items, total: items.length };
  }

  async hasOpenSubmission(businessId: string, kinds: readonly string[]): Promise<boolean> {
    return [...this.submissions.values()].some(
      (row) =>
        row.businessId === businessId &&
        kinds.includes(row.kind) &&
        ['pending', 'needs_info'].includes(row.status),
    );
  }

  /* -------------------------------------------------------------- reports */

  async insertReport(
    row: Partial<BusinessReportRow> & { businessId: string; kind: string; payload: unknown },
  ): Promise<BusinessReportRow> {
    const created = {
      id: this.nextId('report'),
      reporterUserId: null,
      status: 'open',
      resolution: null,
      caseId: null,
      decidedBy: null,
      decidedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...row,
    } as BusinessReportRow;
    this.reports.set(created.id, created);
    return created;
  }

  async findReport(id: string): Promise<BusinessReportRow | undefined> {
    return this.reports.get(id);
  }

  async updateReport(
    id: string,
    patch: Partial<BusinessReportRow>,
  ): Promise<BusinessReportRow | undefined> {
    const existing = this.reports.get(id);
    if (existing === undefined) return undefined;
    const updated = { ...existing, ...patch } as BusinessReportRow;
    this.reports.set(id, updated);
    return updated;
  }

  async listReports(): Promise<{ items: BusinessReportRow[]; total: number }> {
    const items = [...this.reports.values()];
    return { items, total: items.length };
  }

  reportsFiled = 0;
  async countReportsBy(): Promise<number> {
    return this.reportsFiled;
  }

  /* -------------------------------------------------------- verifications */

  async insertVerification(
    row: Partial<VerificationRow> & { subjectType: string; subjectId: string; kind: string },
  ): Promise<VerificationRow> {
    const created = {
      id: this.nextId('verification'),
      status: 'pending',
      documentMediaIds: [],
      reference: null,
      submittedBy: null,
      note: null,
      decidedBy: null,
      decidedAt: null,
      expiresAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...row,
    } as VerificationRow;
    this.verifications.set(created.id, created);
    return created;
  }

  async findVerification(id: string): Promise<VerificationRow | undefined> {
    return this.verifications.get(id);
  }

  /* TASK-327 · a licence's own fields, and the expiry sweep as the SQL answers it. */
  readonly licenceDetails = new Map<
    string,
    { trade: string; issuingAuthority: string; region: string }
  >();

  async insertLicenceDetails(
    verificationId: string,
    details: { trade: string; issuingAuthority: string; region: string },
  ): Promise<void> {
    this.licenceDetails.set(verificationId, details);
  }

  async licenceDetailsOf(verificationIds: readonly string[]) {
    return new Map(
      verificationIds.flatMap((id) => {
        const details = this.licenceDetails.get(id);
        return details === undefined ? [] : [[id, details] as const];
      }),
    );
  }

  private liveOfKind(subjectId: string, kind: string, now: Date): VerificationRow[] {
    return [...this.verifications.values()].filter(
      (row) =>
        row.subjectType === 'business' &&
        row.subjectId === subjectId &&
        row.kind === kind &&
        row.status === 'approved' &&
        (row.expiresAt === null || row.expiresAt.getTime() > now.getTime()),
    );
  }

  async liveLicenceOf(businessId: string, now: Date): Promise<VerificationRow | undefined> {
    return this.liveOfKind(businessId, 'license', now).toSorted(
      (a, b) =>
        (b.expiresAt?.getTime() ?? Number.POSITIVE_INFINITY) -
        (a.expiresAt?.getTime() ?? Number.POSITIVE_INFINITY),
    )[0];
  }

  async licencesExpiringOn(day: string): Promise<VerificationRow[]> {
    const all = [...this.verifications.values()];
    return all.filter(
      (row) =>
        row.subjectType === 'business' &&
        row.kind === 'license' &&
        row.status === 'approved' &&
        row.expiresAt?.toISOString().slice(0, 10) === day &&
        !all.some(
          (later) =>
            later.id !== row.id &&
            later.subjectType === 'business' &&
            later.subjectId === row.subjectId &&
            later.kind === 'license' &&
            later.status === 'approved' &&
            (later.expiresAt === null ||
              later.expiresAt.getTime() > (row.expiresAt?.getTime() ?? 0)),
        ),
    );
  }

  /* TASK-327 · a badge withheld while its paid right is gone, as the SQL answers it. */
  readonly licenceSuspensions = new Map<string, Date>();

  private pageOf(rows: BusinessRow[], afterId: string | null, limit: number): BusinessRow[] {
    return rows
      .filter((row) => afterId === null || row.id > afterId)
      .toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, limit);
  }

  async licenceBadgeHolders(afterId: string | null, limit: number): Promise<BusinessRow[]> {
    return this.pageOf(
      [...this.businesses.values()].filter((row) => row.licenseVerifiedAt !== null),
      afterId,
      limit,
    );
  }

  async licenceBadgesSuspended(afterId: string | null, limit: number): Promise<BusinessRow[]> {
    return this.pageOf(
      [...this.businesses.values()].filter((row) => this.licenceSuspensions.has(row.id)),
      afterId,
      limit,
    );
  }

  async suspendLicenceBadge(businessId: string, _now: Date): Promise<boolean> {
    const listing = this.businesses.get(businessId);
    if (listing === undefined || listing.licenseVerifiedAt === null) return false;
    this.licenceSuspensions.set(businessId, listing.licenseVerifiedAt);
    this.businesses.set(businessId, { ...listing, licenseVerifiedAt: null });
    return true;
  }

  async restoreLicenceBadge(businessId: string, now: Date): Promise<boolean> {
    const held = this.licenceSuspensions.get(businessId);
    if (held === undefined) return false;
    this.licenceSuspensions.delete(businessId);
    const listing = this.businesses.get(businessId);
    if (listing === undefined || listing.licenseVerifiedAt !== null) return false;
    if (this.liveOfKind(businessId, 'license', now).length === 0) return false;
    this.businesses.set(businessId, { ...listing, licenseVerifiedAt: held });
    return true;
  }

  async expireVerificationRows(now: Date) {
    const due = [...this.verifications.values()].filter(
      (row) =>
        row.status === 'approved' &&
        row.expiresAt !== null &&
        row.expiresAt.getTime() <= now.getTime(),
    );
    for (const row of due) this.verifications.set(row.id, { ...row, status: 'expired' });
    return due.map((row) => {
      const badgeCleared =
        row.subjectType === 'business' &&
        this.liveOfKind(row.subjectId, row.kind, now).length === 0;
      if (badgeCleared) {
        const listing = this.businesses.get(row.subjectId);
        if (listing !== undefined) {
          this.businesses.set(row.subjectId, {
            ...listing,
            ...(row.kind === 'license' ? { licenseVerifiedAt: null } : { verifiedAt: null }),
          });
        }
      }
      return {
        id: row.id,
        subjectType: row.subjectType,
        subjectId: row.subjectId,
        kind: row.kind,
        badgeCleared,
      };
    });
  }

  async expireVerifications(now: Date): Promise<string[]> {
    return (await this.expireVerificationRows(now)).map((row) => row.id);
  }

  async updateVerification(
    id: string,
    patch: Partial<VerificationRow>,
  ): Promise<VerificationRow | undefined> {
    const existing = this.verifications.get(id);
    if (existing === undefined) return undefined;
    const updated = { ...existing, ...patch } as VerificationRow;
    this.verifications.set(id, updated);
    return updated;
  }

  async verificationsFor(subjectType: string, subjectId: string): Promise<VerificationRow[]> {
    return [...this.verifications.values()].filter(
      (row) => row.subjectType === subjectType && row.subjectId === subjectId,
    );
  }

  async listVerifications(): Promise<{ items: VerificationRow[]; total: number }> {
    const items = [...this.verifications.values()];
    return { items, total: items.length };
  }

  /* ------------------------------------------------- duplicates and venues */

  async duplicateCandidates(): Promise<
    { id: string; name: string; coordinates: unknown; phone: string | null; status: string }[]
  > {
    return this.duplicateRows.map((row) => ({ ...row, status: row.status ?? 'published' }));
  }

  /** Every venue query, so a test can tell the index path from the fallback. */
  readonly venueQueries: { ids?: readonly string[]; text?: string }[] = [];

  async searchVenues(
    query: {
      ids?: readonly string[];
      text?: string;
    } = {},
  ): Promise<Record<string, unknown>[]> {
    this.venueQueries.push(query);
    if (query.ids === undefined) return this.venueRows;
    // Hydration: the rows the index named, in the index's order.
    const byId = new Map(this.venueRows.map((row) => [row['id'] as string, row]));
    return query.ids.flatMap((id) => {
      const row = byId.get(id);
      return row === undefined ? [] : [row];
    });
  }
}

/**
 * `VENUE_INDEX` over the fake store's venue rows (P44).
 *
 * Answers every row id by default — the index agreeing with the database — and
 * throws when `unreachable`, which is how the fallback is exercised.
 */
export class FakeVenueIndex {
  unreachable = false;
  /** When set, the ids the index answers instead of every row. */
  answer: string[] | undefined;
  readonly asked: object[] = [];

  constructor(private readonly store: FakeBusinessStore) {}

  async find(query: object): Promise<readonly string[]> {
    this.asked.push(query);
    if (this.unreachable) throw new Error('connect ECONNREFUSED opensearch:9200');
    return this.answer ?? this.store.venueRows.map((row) => row['id'] as string);
  }
}

/** `VENUE_OCCUPANCY` with fixed answers (P44). */
export class FakeVenueOccupancy {
  failing = false;
  readonly blocked = new Map<string, number>();

  async blockedPlaces(): Promise<ReadonlyMap<string, number>> {
    if (this.failing) throw new Error('restaurant store unavailable');
    return this.blocked;
  }
}

/*
 * ---------------------------------------------------------------------------
 * The other modules' ports
 * ---------------------------------------------------------------------------
 */

/** A `CategoryService` over a fixed set of active categories. */
export class FakeCategoryService {
  constructor(private readonly active: Set<string> = new Set([RESTAURANT, DENTIST])) {}

  async get(id: string): Promise<{ id: string; status: string }> {
    if (!this.active.has(id)) throw new Error(`No category ${id}.`);
    return { id, status: 'active' };
  }
}

/** An `AttributeService` serving one group with one attribute. */
export class FakeAttributeService {
  constructor(
    private readonly attribute: {
      id: string;
      label: string;
      type: string;
      options: { id: string }[];
    } = {
      id: ATTRIBUTE,
      label: 'Payment methods',
      type: 'multi_select',
      options: [{ id: 'option-cash' }, { id: 'option-card' }],
    },
  ) {}

  async tree(): Promise<{ attributes: unknown[] }[]> {
    return [{ attributes: [this.attribute] }];
  }
}

/** A `LocationService` that resolves one country and one point-in-polygon. */
export class FakeLocationService {
  containingId: string | undefined;

  constructor(
    private readonly country: string | null = 'GB',
    private readonly timezone: string | null = 'Europe/London',
  ) {}

  async ancestors(
    id: string,
  ): Promise<{ id: string; kind: string; code: string | null; name: string }[]> {
    return this.country === null
      ? [{ id, kind: 'city', code: null, name: 'Springfield' }]
      : [
          { id: 'country', kind: 'country', code: this.country, name: 'United Kingdom' },
          { id, kind: 'city', code: null, name: 'London' },
        ];
  }

  async get(): Promise<{ timezone: string | null }> {
    return { timezone: this.timezone };
  }

  async containing(): Promise<{ id: string; timezone: string | null } | undefined> {
    return this.containingId === undefined
      ? undefined
      : { id: this.containingId, timezone: this.timezone };
  }
}

/**
 * A `ModeEligibilityRegistry` with a fixed opinion per category.
 *
 * The venue tests drive this: a category listed in `ineligible` denies, exactly
 * as `CategoryEligibilityHook` would once an administrator had written a rule.
 */
export class FakeModeRegistry {
  readonly asked: { featureKey: string; categoryIds: readonly string[] }[] = [];

  constructor(private readonly ineligible: Set<string> = new Set()) {}

  async eligible(
    featureKey: string,
    context: { categoryIds?: readonly string[] },
  ): Promise<{ eligible: boolean }> {
    const categoryIds = context.categoryIds ?? [];
    this.asked.push({ featureKey, categoryIds });
    // Any one qualifying category is enough — the reading `CategoryEligibilityService`
    // already takes of PDD §6 step 5. An empty list has none, which `some`
    // answers `false` for on its own.
    return { eligible: categoryIds.some((id) => !this.ineligible.has(id)) };
  }
}

/** An `RbacService` that remembers grants and revocations. */
export class FakeRbac {
  readonly grants: { userId: string; role: string; scopeId?: string }[] = [];
  readonly revoked: string[] = [];
  private sequence = 0;

  async grant(input: {
    userId: string;
    role: string;
    scopeId?: string;
  }): Promise<{ id: string; userId: string; role: string }> {
    this.sequence += 1;
    this.grants.push(input);
    return { id: `assignment-${String(this.sequence)}`, userId: input.userId, role: input.role };
  }

  async assignmentsAt(scopeId: string): Promise<{ id: string; userId: string; role: string }[]> {
    return this.grants
      .filter((grant) => grant.scopeId === scopeId)
      .map((grant, index) => ({
        id: `assignment-${String(index + 1)}`,
        userId: grant.userId,
        role: grant.role,
      }));
  }

  async revoke(assignmentId: string): Promise<void> {
    this.revoked.push(assignmentId);
  }

  async can(): Promise<boolean> {
    return true;
  }
}

/** A `NotificationsService` that records triggers instead of sending them. */
/**
 * `ACCOUNT_EMAIL_PROOF` (TASK-254): the addresses each account has proved. Empty
 * by default, so every earlier test keeps the link-in-the-email path.
 */
export class FakeAccountEmailProof {
  readonly verified = new Map<string, string>();
  failing = false;

  async isVerifiedEmailOf(userId: string, email: string): Promise<boolean> {
    if (this.failing) throw new Error('users unreadable');
    return this.verified.get(userId)?.toLowerCase() === email.trim().toLowerCase();
  }
}

export class FakeNotifications {
  readonly triggers: { templateKey: string; variables?: Record<string, unknown> }[] = [];

  async trigger(input: {
    templateKey: string;
    variables?: Record<string, unknown>;
  }): Promise<{ notificationId: string; enqueued: number }> {
    this.triggers.push({ templateKey: input.templateKey, variables: input.variables });
    return { notificationId: 'notification-1', enqueued: 1 };
  }
}

export class FakeAudit {
  readonly records: { action: string; entityId: string; before: unknown; after: unknown }[] = [];

  async record(entry: {
    action: string;
    entityId: string;
    before?: unknown;
    after?: unknown;
  }): Promise<void> {
    this.records.push({
      action: entry.action,
      entityId: entry.entityId,
      before: entry.before ?? null,
      after: entry.after ?? null,
    });
  }
}

export class FakeEventBus {
  readonly published: { name: string; payload: unknown }[] = [];

  async publish(event: { name: string; payload: unknown }): Promise<void> {
    this.published.push({ name: event.name, payload: event.payload });
  }
}

/** A `DataSource` whose `transaction` just runs the work. Enough for the audit. */
export const fakeDataSource = () =>
  ({
    transaction: async <T>(work: (manager: unknown) => Promise<T>) => work({}),
  }) as never;
