/**
 * Programs, applications and audits (TASK-106a · `MON-3`; feature map §39
 * "Program builder per category (criteria, audits, badge) … fair-price
 * estimate tool config").
 *
 * - **A program is a category's.** One per category; its criteria are frozen
 *   once it has opened, because every audit cites them by key.
 * - **An application is asked at the act.** The `certified_partners` flag, the
 *   program open, the business listing the program's category (or a narrower
 *   one under it) — every cross-module question runs before the transaction.
 * - **Only an audit certifies.** `certify` is refused unless the latest audit
 *   passed every criterion; an audit is append-only and recorded once.
 * - **Every administrator write is audited** in its own transaction
 *   (`admin_audit`); a business's own apply and withdraw are its acts, not an
 *   administrator's, and are recorded on the row.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  certificationAuditable,
  certificationAuditIssue,
  certificationAuditPassed,
  certificationTransition,
  certifiedProgramTransition,
  certifiedProgramUpdateIssue,
  fairPriceEstimatesFor,
  type Certification,
  type CertificationAuditInput,
  type CertificationDecisionInput,
  type CertificationState,
  type CertifiedProgram,
  type CertifiedProgramAction,
  type CertifiedProgramBadge,
  type CertifiedProgramInput,
  type CertifiedProgramUpdate,
  type FairPriceEstimates,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  SERVICE_PROVIDERS,
  type ServiceProvidersPort,
} from '../../business/service-providers/service-providers.port.js';
import { CategoryService } from '../../taxonomy/categories/category.service.js';
import { PARTNER_AUDIT_ACTIONS, PARTNER_AUDIT_ENTITY_TYPES } from './partners.constants.js';
import {
  ONE_LIVE_CERTIFICATION,
  PartnersStore,
  PROGRAM_CATEGORY_CONSTRAINT,
  type AuditRow,
  type CertificationRow,
  type ProgramRow,
} from './partners.store.js';
import { PartnerRejectedError, type CertifiedBusinessesPort } from './partners.types.js';

@Injectable()
export class CertifiedProgramsService implements CertifiedBusinessesPort {
  private readonly logger = new Logger(CertifiedProgramsService.name);

  constructor(
    private readonly store: PartnersStore,
    private readonly audit: AuditService,
    private readonly flags: FlagsService,
    private readonly categories: CategoryService,
    @Inject(SERVICE_PROVIDERS) private readonly providers: ServiceProvidersPort,
  ) {}

  /* ---------------------------------------------------------------- programs */

  async listPrograms(): Promise<CertifiedProgram[]> {
    return (await this.store.listPrograms()).map(toProgram);
  }

  async getProgram(id: string): Promise<CertifiedProgram> {
    return toProgram(await this.programOr404(id));
  }

  async createProgram(input: CertifiedProgramInput, actorId: string): Promise<CertifiedProgram> {
    try {
      await this.categories.get(input.categoryId);
    } catch {
      throw new PartnerRejectedError('invalid', 'No such category.');
    }
    try {
      const row = await this.store.transaction(async (manager) => {
        const created = await this.store.insertProgram(manager, { ...input, createdBy: actorId });
        await this.audit.record(
          {
            actorId,
            action: PARTNER_AUDIT_ACTIONS.programCreate,
            entityType: PARTNER_AUDIT_ENTITY_TYPES.program,
            entityId: created.id,
            before: null,
            after: toProgram(created),
          },
          manager,
        );
        return created;
      });
      return toProgram(row);
    } catch (error) {
      if (isUniqueViolation(error, PROGRAM_CATEGORY_CONSTRAINT)) {
        throw new PartnerRejectedError('conflict', 'That category already has a program.');
      }
      throw error;
    }
  }

  async updateProgram(
    id: string,
    input: CertifiedProgramUpdate,
    actorId: string,
  ): Promise<CertifiedProgram> {
    const row = await this.store.transaction(async (manager) => {
      const before = await this.store.program(id, manager, true);
      if (before === null) throw notFound('program');
      if (certifiedProgramUpdateIssue(before, input) !== null) {
        throw new PartnerRejectedError(
          'frozen',
          'A program’s criteria cannot change once it has opened: audits cite them.',
        );
      }
      const after = await this.store.updateProgram(manager, id, input);
      await this.audit.record(
        {
          actorId,
          action: PARTNER_AUDIT_ACTIONS.programUpdate,
          entityType: PARTNER_AUDIT_ENTITY_TYPES.program,
          entityId: id,
          before: toProgram(before),
          after: toProgram(after),
        },
        manager,
      );
      return after;
    });
    return toProgram(row);
  }

  async transitionProgram(
    id: string,
    action: CertifiedProgramAction,
    actorId: string,
  ): Promise<CertifiedProgram> {
    const row = await this.store.transaction(async (manager) => {
      const before = await this.store.program(id, manager, true);
      if (before === null) throw notFound('program');
      const to = certifiedProgramTransition(before.state, action);
      if (to === null) {
        throw new PartnerRejectedError(
          'invalid_transition',
          `A ${before.state} program cannot ${action}.`,
        );
      }
      const after = await this.store.setProgramState(manager, id, to);
      await this.audit.record(
        {
          actorId,
          action: PARTNER_AUDIT_ACTIONS.programTransition,
          entityType: PARTNER_AUDIT_ENTITY_TYPES.program,
          entityId: id,
          before: { state: before.state },
          after: { state: after.state, action },
        },
        manager,
      );
      return after;
    });
    return toProgram(row);
  }

  /**
   * The public fair-price read: an **open** program's ranges for one country.
   * A draft or closed program is the same 404 as none.
   */
  async estimates(id: string, region: string): Promise<FairPriceEstimates> {
    const program = await this.store.program(id);
    if (program?.state !== 'open') throw notFound('program');
    return fairPriceEstimatesFor(toProgram(program), region);
  }

  /** The open programs a business could apply to: those on any of its categories' paths. */
  async programsFor(businessId: string): Promise<CertifiedProgram[]> {
    const facts = (await this.providers.describe([businessId])).get(businessId);
    if (facts === undefined) throw notFound('business');
    const paths = await Promise.all(facts.categoryIds.map((id) => this.pathOf(id)));
    const categories = [...new Set(paths.flat())];
    return (await this.store.programsIn(categories, 'open')).map(toProgram);
  }

  /* ---------------------------------------------------------- certifications */

  async certificationsOfBusiness(businessId: string): Promise<Certification[]> {
    return this.present(await this.store.certificationsOfBusiness(businessId));
  }

  async listCertifications(filter: {
    readonly programId: string | null;
    readonly state: CertificationState | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<{ items: Certification[]; nextAfter: string | null }> {
    const rows = await this.store.listCertifications({ ...filter, limit: filter.limit + 1 });
    const page = rows.slice(0, filter.limit);
    return {
      items: await this.present(page),
      nextAfter: rows.length > filter.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async getCertification(id: string): Promise<Certification> {
    const row = await this.store.certification(id);
    if (row === null) throw notFound('certification');
    const [presented] = await this.present([row]);
    return presented as Certification;
  }

  /**
   * A business applies. Asked before the transaction (P60): the flag, the
   * listing, its categories against the program's.
   */
  async apply(businessId: string, programId: string, actorId: string): Promise<Certification> {
    const facts = (await this.providers.describe([businessId])).get(businessId);
    if (facts === undefined) throw notFound('business');
    const on = await this.flags.isOn('certified_partners', {
      userId: actorId,
      country: facts.country ?? undefined,
    });
    if (!on) {
      throw new PartnerRejectedError(
        'switched_off',
        'The Certified Partner Program is not open here.',
      );
    }
    const program = await this.store.program(programId);
    if (program === null) throw notFound('program');
    if (program.state !== 'open') {
      throw new PartnerRejectedError('not_open', 'That program is not taking applications.');
    }
    const paths = await Promise.all(facts.categoryIds.map((id) => this.pathOf(id)));
    if (!paths.some((path) => path.includes(program.categoryId))) {
      throw new PartnerRejectedError(
        'not_eligible',
        'Only a business listed in the program’s category can apply.',
      );
    }
    try {
      const row = await this.store.transaction((manager) =>
        this.store.insertCertification(manager, { programId, businessId, appliedBy: actorId }),
      );
      return this.getCertification(row.id);
    } catch (error) {
      if (isUniqueViolation(error, ONE_LIVE_CERTIFICATION)) {
        throw new PartnerRejectedError(
          'conflict',
          'This business already has a place in that program.',
        );
      }
      throw error;
    }
  }

  /** The business leaves, from any live state. Never gated: a switch turned off must not trap anybody. */
  async withdraw(businessId: string, certificationId: string): Promise<Certification> {
    await this.store.transaction(async (manager) => {
      const row = await this.store.certification(certificationId, manager, true);
      if (row?.businessId !== businessId) throw notFound('certification');
      const to = certificationTransition(row.state, 'withdraw');
      if (to === null) {
        throw new PartnerRejectedError(
          'invalid_transition',
          `A ${row.state} application cannot be withdrawn.`,
        );
      }
      await this.store.setCertificationState(manager, row.id, to, null);
    });
    return this.getCertification(certificationId);
  }

  /** One audit of an application under review (or a member's re-audit). Append-only. */
  async recordAudit(
    certificationId: string,
    input: CertificationAuditInput,
    actorId: string,
  ): Promise<Certification> {
    await this.store.transaction(async (manager) => {
      const row = await this.store.certification(certificationId, manager, true);
      if (row === null) throw notFound('certification');
      if (!certificationAuditable(row.state)) {
        throw new PartnerRejectedError(
          'invalid_transition',
          `A ${row.state} application cannot be audited; start a review first.`,
        );
      }
      const program = await this.store.program(row.programId, manager);
      if (program === null) throw notFound('program');
      const issue = certificationAuditIssue(program.criteria, input.results);
      if (issue !== null) {
        throw new PartnerRejectedError(
          'invalid',
          `The audit does not match the program: ${issue}.`,
        );
      }
      const audit = await this.store.insertAudit(manager, {
        certificationId,
        results: input.results,
        note: input.note,
        passed: certificationAuditPassed(input.results),
      });
      await this.audit.record(
        {
          actorId,
          action: PARTNER_AUDIT_ACTIONS.certificationAudit,
          entityType: PARTNER_AUDIT_ENTITY_TYPES.certification,
          entityId: certificationId,
          before: null,
          after: toAudit(audit),
        },
        manager,
      );
    });
    return this.getCertification(certificationId);
  }

  /** An administrator's decision. `certify` needs the latest audit to have passed every criterion. */
  async decide(
    certificationId: string,
    input: CertificationDecisionInput,
    actorId: string,
  ): Promise<Certification> {
    await this.store.transaction(async (manager) => {
      const row = await this.store.certification(certificationId, manager, true);
      if (row === null) throw notFound('certification');
      const to = certificationTransition(row.state, input.action);
      if (to === null) {
        throw new PartnerRejectedError(
          'invalid_transition',
          `A ${row.state} application cannot be ${input.action}ed.`,
        );
      }
      if (input.action === 'certify') {
        const latest = await this.store.latestAudit(manager, row.id);
        if (latest?.passed !== true) {
          throw new PartnerRejectedError(
            'audit_required',
            'Certify only after an audit that passed every criterion.',
          );
        }
      }
      const after = await this.store.setCertificationState(manager, row.id, to, input.reason);
      await this.audit.record(
        {
          actorId,
          action: PARTNER_AUDIT_ACTIONS.certificationDecision,
          entityType: PARTNER_AUDIT_ENTITY_TYPES.certification,
          entityId: row.id,
          before: { state: row.state },
          after: { state: after.state, action: input.action, reason: input.reason },
        },
        manager,
      );
    });
    return this.getCertification(certificationId);
  }

  /* ----------------------------------------------------------------- the port */

  async certifiedAmong(businessIds: readonly string[]): Promise<ReadonlySet<string>> {
    return new Set((await this.certifiedProgramsAmong(businessIds)).keys());
  }

  /** Each member's programs in program-id order, so two reads of one page agree. */
  async certifiedProgramsAmong(
    businessIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly CertifiedProgramBadge[]>> {
    try {
      const rows = await this.store.certifiedOf(businessIds);
      if (rows.length === 0) return new Map();
      const programs = await this.store.programsByIds([...new Set(rows.map((r) => r.programId))]);
      const labelOf = new Map(programs.map((program) => [program.id, program.badgeLabel]));
      const found = new Map<string, CertifiedProgramBadge[]>();
      for (const row of rows.toSorted((a, b) => a.programId.localeCompare(b.programId))) {
        const badgeLabel = labelOf.get(row.programId);
        if (badgeLabel === undefined) continue;
        found.set(row.businessId, [
          ...(found.get(row.businessId) ?? []),
          { programId: row.programId, badgeLabel },
        ]);
      }
      return found;
    } catch (error) {
      this.logger.warn(
        `could not read certified members: ${error instanceof Error ? error.message : String(error)}`,
      );
      return new Map();
    }
  }

  /* ----------------------------------------------------------------- helpers */

  /** A category and its ancestors, broadest first; an unknown category is an empty path. */
  async pathOf(categoryId: string): Promise<string[]> {
    try {
      return (await this.categories.ancestors(categoryId)).map((node) => node.id);
    } catch {
      return [];
    }
  }

  private async programOr404(id: string): Promise<ProgramRow> {
    const row = await this.store.program(id);
    if (row === null) throw notFound('program');
    return row;
  }

  private async present(rows: readonly CertificationRow[]): Promise<Certification[]> {
    const [programs, audits] = await Promise.all([
      this.store.programsByIds([...new Set(rows.map((row) => row.programId))]),
      this.store.auditsOf(rows.map((row) => row.id)),
    ]);
    const byId = new Map(programs.map((program) => [program.id, program]));
    return rows.map((row) => {
      const program = byId.get(row.programId);
      return {
        id: row.id,
        programId: row.programId,
        programName: program?.name ?? '',
        badgeLabel: program?.badgeLabel ?? '',
        businessId: row.businessId,
        state: row.state,
        reason: row.reason,
        appliedAt: row.appliedAt.toISOString(),
        certifiedAt: row.certifiedAt?.toISOString() ?? null,
        decidedAt: row.decidedAt?.toISOString() ?? null,
        billingStatus: row.billingStatus,
        audits: audits.filter((audit) => audit.certificationId === row.id).map(toAudit),
      };
    });
  }
}

export function toProgram(row: ProgramRow): CertifiedProgram {
  return {
    id: row.id,
    categoryId: row.categoryId,
    name: row.name,
    description: row.description,
    badgeLabel: row.badgeLabel,
    criteria: [...row.criteria],
    estimates: [...row.estimates],
    state: row.state,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toAudit(row: AuditRow): Certification['audits'][number] {
  return {
    id: row.id,
    results: [...row.results],
    note: row.note,
    passed: row.passed,
    auditedAt: row.auditedAt.toISOString(),
  };
}

function notFound(what: string): PartnerRejectedError {
  return new PartnerRejectedError('not_found', `No such ${what}.`);
}

export function isUniqueViolation(error: unknown, constraint: string): boolean {
  const driver = (error as { driverError?: { code?: unknown; constraint?: unknown } }).driverError;
  const code = (error as { code?: unknown }).code ?? driver?.code;
  const named = (error as { constraint?: unknown }).constraint ?? driver?.constraint;
  return code === '23505' && named === constraint;
}
