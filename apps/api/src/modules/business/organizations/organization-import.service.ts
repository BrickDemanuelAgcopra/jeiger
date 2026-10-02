/**
 * The import engine — §27 row 1's "bulk updates (profile, hours, photos, CTAs,
 * highlights)" and its Super Admin "import engine" (P101a · `ADS-3`; ADR-141).
 *
 * **Two acts, so a file is read before it writes anything.**
 *
 * 1. **Validate** (`POST …/imports`, `@Requires('enterprise.bulk')`): the pure
 *    half is `parseOrganizationImport` (the header against the closed column
 *    catalogue, every cell against the schema its listing service applies, the
 *    both-or-neither pairs, the row cap `enterprise.import_max_rows`). The
 *    server's half, here: each row's location must be an **active** location of
 *    this organization; the importer must hold `permission.business.edit` **at
 *    that listing** (asked through `RbacService.can`, so a grant narrowed to a
 *    module, or a parent the listing has left, refuses the row); and a row that
 *    sets highlights or a CTA asks `highlights` / `branding` of the importer for
 *    that listing — the question the single routes' `@Requires` asks. Nothing
 *    is written to any listing; the dry run is stored.
 * 2. **Apply** (`POST …/imports/:id/apply`): under the import's row lock, each
 *    row is re-checked (a location may have left since) and written **through
 *    the listing's own services** — `BusinessService.update`,
 *    `HoursService.setWeeklyHours`/`putSpecialHours`,
 *    `BusinessService.setHighlights`, `PageBrandingService.set` — one section at
 *    a time, so every rule a dashboard edit obeys (lengths and the highlight
 *    vocabulary from configuration, the audit row, `business.updated`) holds,
 *    and a refused section is recorded with the service's own words while the
 *    rest carry on. The row lock makes a double click one apply.
 *
 * Photos are not a column (q960). Apply runs inside the request (q958).
 */

import { HttpException, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  importSectionsOf,
  isBusinessIdReference,
  parseOrganizationImport,
  type DatedHours,
  type FeatureKey,
  type OrganizationImport,
  type OrganizationImportList,
  type OrganizationImportProblem,
  type OrganizationImportResult,
  type OrganizationImportRow,
  type OrganizationImportSection,
  type WeeklyHours,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import { BusinessStore } from '../business.store.js';
import { HoursRejectedError, HoursService } from '../hours/hours.service.js';
import { BusinessRejectedError, BusinessService } from '../listing/business.service.js';
import { PageBrandingService } from '../page/page-branding.service.js';
import {
  ORGANIZATION_AUDIT_ACTIONS,
  ORGANIZATION_EDIT,
  ORGANIZATION_ENTITY_TYPES,
  ORGANIZATION_IMPORTS_LISTED,
} from './organization.constants.js';
import type { OrganizationImportRecordRow } from './organization.entity.js';
import { OrganizationRejectedError } from './organization.errors.js';
import { OrganizationStore } from './organization.store.js';

/** The capability a section needs beyond `permission.business.edit` — the single routes' `@Requires`. */
const SECTION_FEATURES: Partial<Record<OrganizationImportSection, FeatureKey>> = {
  highlights: 'highlights',
  cta: 'branding',
};

/** Who is importing, as the pipeline needs them: the request's own context. */
export interface Importer {
  readonly userId: string;
  readonly context: EntitlementContext;
}

@Injectable()
export class OrganizationImportService {
  private readonly logger = new Logger(OrganizationImportService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: OrganizationStore,
    private readonly businessStore: BusinessStore,
    private readonly businesses: BusinessService,
    private readonly hours: HoursService,
    private readonly branding: PageBrandingService,
    private readonly rbac: RbacService,
    private readonly resolver: EntitlementResolver,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
  ) {}

  /* ---------------------------------------------------------- validate */

  async create(
    organizationId: string,
    csv: string,
    importer: Importer,
  ): Promise<OrganizationImport> {
    const organization = await this.store.findById(organizationId);
    if (organization === undefined) {
      throw new OrganizationRejectedError('not_found', 'No such organization.');
    }
    if (organization.status !== 'active') {
      throw new OrganizationRejectedError(
        'not_active',
        `This organization is ${organization.status}.`,
      );
    }

    const maxRows = await this.config.get('enterprise.import_max_rows', {});
    const parsed = parseOrganizationImport(csv, maxRows);
    const problems: OrganizationImportProblem[] = [...parsed.problems];
    const resolved = await this.store.resolveLocations(
      organizationId,
      parsed.rows.map((row) => row.location),
    );

    const rows: OrganizationImportRow[] = [];
    for (const row of parsed.rows) {
      const location = resolved.get(row.location);
      if (location === undefined) {
        problems.push({
          record: row.record,
          column: 'location',
          code: 'unknown_location',
          message: isBusinessIdReference(row.location)
            ? 'That listing is not a location of this organization.'
            : `No location of this organization has store code "${row.location}".`,
        });
        continue;
      }
      const sections = importSectionsOf(row.changes);
      // oxlint-disable-next-line no-await-in-loop -- a few indexed reads per row, bounded by the row cap.
      const refusal = await this.refusalFor(importer, location.businessId, sections);
      if (refusal !== null) {
        problems.push({
          record: row.record,
          column: refusal.column,
          code: refusal.code,
          message: refusal.message,
        });
        continue;
      }
      rows.push({
        record: row.record,
        location: row.location,
        businessId: location.businessId,
        sections,
        changes: row.changes,
      });
    }

    // Two references (a store code and an id) can name one listing.
    const seen = new Map<string, number>();
    const kept: OrganizationImportRow[] = [];
    for (const row of rows) {
      const earlier = seen.get(row.businessId);
      if (earlier === undefined) {
        seen.set(row.businessId, row.record);
        kept.push(row);
      } else {
        problems.push({
          record: row.record,
          column: 'location',
          code: 'duplicate_location',
          message: `Record ${earlier} already updates this location.`,
        });
      }
    }
    problems.sort((left, right) => (left.record ?? 0) - (right.record ?? 0));

    const record = await this.dataSource.transaction(async (manager) => {
      const inserted = await this.store.insertImport(
        { organizationId, rows: kept, problems, createdBy: importer.userId },
        manager,
      );
      await this.audit.record(
        {
          actorId: importer.userId,
          action: ORGANIZATION_AUDIT_ACTIONS.importCreate,
          entityType: ORGANIZATION_ENTITY_TYPES.import,
          entityId: inserted.id,
          before: null,
          after: { organizationId, rows: kept.length, problems: problems.length },
        },
        manager,
      );
      return inserted;
    });
    return toImport(record);
  }

  /* -------------------------------------------------------------- apply */

  async apply(
    organizationId: string,
    importId: string,
    importer: Importer,
  ): Promise<OrganizationImport> {
    const record = await this.dataSource.transaction(async (manager) => {
      const locked = await this.store.lockImport(importId, manager);
      if (locked?.organizationId !== organizationId) {
        throw new OrganizationRejectedError('not_found', 'No such import here.');
      }
      if (locked.status !== 'validated') {
        throw new OrganizationRejectedError(
          'import_not_open',
          `This import is already ${locked.status}.`,
        );
      }
      const organization = await this.store.findById(organizationId, manager);
      if (organization?.status !== 'active') {
        throw new OrganizationRejectedError('not_active', 'This organization is not active.');
      }

      const still = await this.store.resolveLocations(
        organizationId,
        locked.rows.map((row) => row.businessId),
      );
      const results: OrganizationImportResult[] = [];
      for (const row of locked.rows) {
        // oxlint-disable-next-line no-await-in-loop -- one listing at a time, under the import's lock (ADR-141 §3).
        results.push(await this.applyRow(row, still.has(row.businessId), importer));
      }

      await this.store.markImportApplied(importId, results, importer.userId, manager);
      await this.audit.record(
        {
          actorId: importer.userId,
          action: ORGANIZATION_AUDIT_ACTIONS.importApply,
          entityType: ORGANIZATION_ENTITY_TYPES.import,
          entityId: importId,
          before: { status: 'validated' },
          after: {
            status: 'applied',
            applied: results.filter((result) => result.outcome === 'applied').length,
            partial: results.filter((result) => result.outcome === 'partial').length,
            refused: results.filter((result) => result.outcome === 'refused').length,
          },
        },
        manager,
      );
      return (await this.store.importById(importId, manager)) as OrganizationImportRecordRow;
    });
    return toImport(record);
  }

  async discard(organizationId: string, importId: string, actorId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const locked = await this.store.lockImport(importId, manager);
      if (locked?.organizationId !== organizationId) {
        throw new OrganizationRejectedError('not_found', 'No such import here.');
      }
      if (!(await this.store.markImportDiscarded(importId, manager))) {
        throw new OrganizationRejectedError(
          'import_not_open',
          `This import is already ${locked.status}.`,
        );
      }
      await this.audit.record(
        {
          actorId,
          action: ORGANIZATION_AUDIT_ACTIONS.importDiscard,
          entityType: ORGANIZATION_ENTITY_TYPES.import,
          entityId: importId,
          before: { status: 'validated' },
          after: { status: 'discarded' },
        },
        manager,
      );
    });
  }

  /* -------------------------------------------------------------- reads */

  async read(organizationId: string, importId: string): Promise<OrganizationImport> {
    const record = await this.store.importById(importId);
    if (record?.organizationId !== organizationId) {
      throw new OrganizationRejectedError('not_found', 'No such import here.');
    }
    return toImport(record);
  }

  /** P101f · §40 Enterprise & Networks ▸ Bulk: an organization's uploads, for an administrator. */
  async adminList(organizationId: string): Promise<OrganizationImportList> {
    if ((await this.store.findById(organizationId)) === undefined) {
      throw new OrganizationRejectedError('not_found', 'No such organization.');
    }
    return this.list(organizationId);
  }

  async list(organizationId: string): Promise<OrganizationImportList> {
    const records = await this.store.importsOf(organizationId, ORGANIZATION_IMPORTS_LISTED);
    return {
      items: records.map((record) => ({
        id: record.id,
        status: record.status,
        createdBy: record.createdBy,
        createdAt: record.createdAt.toISOString(),
        appliedAt: record.appliedAt?.toISOString() ?? null,
        rowCount: record.rows.length,
        problemCount: record.problems.length,
      })),
    };
  }

  /* ----------------------------------------------------------- helpers */

  /**
   * Why the importer may not make these changes to this listing, or `null`.
   * Every failure to answer is a refusal — the pipeline's own posture.
   */
  private async refusalFor(
    importer: Importer,
    businessId: string,
    sections: readonly OrganizationImportSection[],
  ): Promise<{ column: string; code: string; message: string } | null> {
    try {
      if (!(await this.rbac.can(importer.userId, ORGANIZATION_EDIT, businessId))) {
        return {
          column: 'location',
          code: 'not_permitted',
          message: 'You may not edit this location.',
        };
      }
      const keys = [...new Set(sections.flatMap((section) => SECTION_FEATURES[section] ?? []))];
      if (keys.length === 0) return null;
      const categoryIds = await this.businessStore.categoryIdsOf(businessId);
      for (const key of keys) {
        // oxlint-disable-next-line no-await-in-loop -- at most two keys; the first refusal ends the row.
        const decision = await this.resolver.can({ ...importer.context, categoryIds }, key, {
          consume: false,
        });
        if (!decision.allowed) {
          return {
            column: key === 'highlights' ? 'highlights' : 'cta_action',
            code: 'not_entitled',
            message: `This location’s ${key === 'highlights' ? 'highlights' : 'call to action'} need ${key}, which your plan does not include here.`,
          };
        }
      }
      return null;
    } catch (error) {
      this.logger.warn(
        `could not decide an import row for ${businessId}; refused: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return {
        column: 'location',
        code: 'not_permitted',
        message: 'This location could not be checked; try again.',
      };
    }
  }

  /** One row, one section at a time; a refused section never stops the next. */
  private async applyRow(
    row: OrganizationImportRow,
    stillLocation: boolean,
    importer: Importer,
  ): Promise<OrganizationImportResult> {
    const applied: OrganizationImportSection[] = [];
    const refused: { section: OrganizationImportSection; message: string }[] = [];

    if (!stillLocation) {
      return {
        record: row.record,
        businessId: row.businessId,
        outcome: 'refused',
        applied,
        refused: row.sections.map((section) => ({
          section,
          message: 'This listing is no longer a location of this organization.',
        })),
      };
    }
    const refusal = await this.refusalFor(importer, row.businessId, row.sections);
    if (refusal !== null) {
      return {
        record: row.record,
        businessId: row.businessId,
        outcome: 'refused',
        applied,
        refused: row.sections.map((section) => ({ section, message: refusal.message })),
      };
    }

    for (const section of row.sections) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- sections in a fixed order; a refused one never stops the next.
        await this.applySection(section, row, importer.userId);
        applied.push(section);
      } catch (error) {
        refused.push({ section, message: this.reasonOf(error, row.businessId, section) });
      }
    }
    return {
      record: row.record,
      businessId: row.businessId,
      outcome: refused.length === 0 ? 'applied' : applied.length === 0 ? 'refused' : 'partial',
      applied,
      refused,
    };
  }

  private async applySection(
    section: OrganizationImportSection,
    row: OrganizationImportRow,
    actorId: string,
  ): Promise<void> {
    const { changes, businessId } = row;
    switch (section) {
      case 'profile':
        await this.businesses.update(businessId, { ...changes.profile }, actorId);
        return;
      case 'hours':
        await this.hours.setWeeklyHours(businessId, (changes.hours ?? {}) as WeeklyHours, actorId);
        return;
      case 'special_hours': {
        const special = changes.specialHours;
        if (special === undefined) return;
        const dated: DatedHours = { ...special, label: null };
        await this.hours.putSpecialHours(businessId, dated, actorId);
        return;
      }
      case 'highlights':
        await this.businesses.setHighlights(businessId, changes.highlights ?? [], actorId);
        return;
      case 'cta':
        if (changes.cta === undefined) return;
        await this.branding.set(businessId, { cta: changes.cta }, actorId);
        return;
    }
  }

  /** The listing service's own words for a refusal it names; never an internal error's text. */
  private reasonOf(error: unknown, businessId: string, section: OrganizationImportSection): string {
    if (error instanceof BusinessRejectedError || error instanceof HoursRejectedError) {
      return error.message;
    }
    if (error instanceof HttpException) {
      const body = error.getResponse();
      if (typeof body === 'string') return body;
      const message = (body as { message?: unknown }).message;
      if (typeof message === 'string') return message;
    }
    this.logger.error(
      `import section ${section} failed for ${businessId}: ` +
        (error instanceof Error ? error.message : 'unknown error'),
    );
    return 'This change could not be applied.';
  }
}

function toImport(record: OrganizationImportRecordRow): OrganizationImport {
  return {
    id: record.id,
    organizationId: record.organizationId,
    status: record.status,
    rows: record.rows,
    problems: record.problems,
    results: record.results,
    createdBy: record.createdBy,
    createdAt: record.createdAt.toISOString(),
    appliedAt: record.appliedAt?.toISOString() ?? null,
  };
}
