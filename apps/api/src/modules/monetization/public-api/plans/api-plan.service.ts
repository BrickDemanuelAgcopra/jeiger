/**
 * The API plan builder (feature map §39: "API plan builder (included calls,
 * rate limits, fields per tier)") — `/admin/api/plans`, audited.
 *
 * A tier is `draft` until an administrator puts it on sale (`active`); `retired`
 * stops new applications choosing it while every application already on it
 * keeps working — withdrawing a product must not switch off somebody's
 * integration. An edit to a live tier applies to every application on it at
 * once (its limits, its fields, its document); that is what a plan builder is
 * for, and `admin_audit` records the before and after.
 */

import { Injectable } from '@nestjs/common';
import {
  ApiPlanInputSchema,
  type ApiPlan,
  type ApiPlanInput,
  type ApiPlanStatus,
  type PublicApiPlan,
} from '@jeiger/contracts';

import { AuditService } from '../../../config/audit.service.js';
import { AUDIT_ACTION, AUDIT_ENTITY } from '../public-api.constants.js';
import { PublicApiRejectedError } from '../public-api.errors.js';
import { PublicApiStore } from '../public-api.store.js';
import type { ApiPlanRow } from '../public-api.types.js';
import { toApiPlan, toPublicApiPlan } from '../public-api.views.js';

/** Which status may follow which. A draft never returns once it has been on sale. */
const PLAN_TRANSITIONS: Readonly<Record<ApiPlanStatus, readonly ApiPlanStatus[]>> = {
  draft: ['active'],
  active: ['retired'],
  retired: ['active'],
};

@Injectable()
export class ApiPlanService {
  constructor(
    private readonly store: PublicApiStore,
    private readonly audit: AuditService,
  ) {}

  async list(status?: ApiPlanStatus): Promise<ApiPlan[]> {
    return (await this.store.listPlans(status)).map(toApiPlan);
  }

  /** What a developer may choose — tiers on sale, nothing internal. */
  async onSale(): Promise<PublicApiPlan[]> {
    return (await this.store.listPlans('active')).map(toPublicApiPlan);
  }

  async get(id: string): Promise<ApiPlanRow> {
    const plan = await this.store.findPlan(id);
    if (plan === null) throw new PublicApiRejectedError('not_found', 'There is no such API plan.');
    return plan;
  }

  /** A tier on sale, by slug — the public docs route's read. */
  async onSaleBySlug(slug: string): Promise<ApiPlanRow> {
    const plan = await this.store.findPlanBySlug(slug);
    if (plan?.status !== 'active') {
      throw new PublicApiRejectedError('not_found', 'There is no such API plan.');
    }
    return plan;
  }

  async create(input: ApiPlanInput, actorId: string): Promise<ApiPlan> {
    const parsed = this.parse(input);
    if ((await this.store.findPlanBySlug(parsed.slug)) !== null) {
      throw new PublicApiRejectedError('slug_taken', 'Another API plan already uses that slug.');
    }
    return this.store.transaction(async (manager) => {
      const row = await this.store.insertPlan(parsed, actorId, manager);
      await this.audit.record(
        {
          actorId,
          action: AUDIT_ACTION.planCreate,
          entityType: AUDIT_ENTITY.plan,
          entityId: row.id,
          after: toApiPlan(row),
        },
        manager,
      );
      return toApiPlan(row);
    });
  }

  async update(id: string, input: ApiPlanInput, actorId: string): Promise<ApiPlan> {
    const parsed = this.parse(input);
    const clash = await this.store.findPlanBySlug(parsed.slug);
    if (clash !== null && clash.id !== id) {
      throw new PublicApiRejectedError('slug_taken', 'Another API plan already uses that slug.');
    }
    return this.store.transaction(async (manager) => {
      const before = await this.store.lockPlan(id, manager);
      if (before === null) {
        throw new PublicApiRejectedError('not_found', 'There is no such API plan.');
      }
      const row = await this.store.updatePlan(id, parsed, actorId, manager);
      await this.audit.record(
        {
          actorId,
          action: AUDIT_ACTION.planUpdate,
          entityType: AUDIT_ENTITY.plan,
          entityId: id,
          before: toApiPlan(before),
          after: toApiPlan(row),
        },
        manager,
      );
      return toApiPlan(row);
    });
  }

  async setStatus(id: string, status: ApiPlanStatus, actorId: string): Promise<ApiPlan> {
    return this.store.transaction(async (manager) => {
      const before = await this.store.lockPlan(id, manager);
      if (before === null) {
        throw new PublicApiRejectedError('not_found', 'There is no such API plan.');
      }
      if (!PLAN_TRANSITIONS[before.status].includes(status)) {
        throw new PublicApiRejectedError(
          'wrong_state',
          `An API plan cannot go from ${before.status} to ${status}.`,
          { status: before.status },
        );
      }
      const row = await this.store.setPlanStatus(id, status, actorId, manager);
      await this.audit.record(
        {
          actorId,
          action: AUDIT_ACTION.planStatus,
          entityType: AUDIT_ENTITY.plan,
          entityId: id,
          before: { status: before.status },
          after: { status: row.status },
        },
        manager,
      );
      return toApiPlan(row);
    });
  }

  /** The DTO checked the shape; this checks the catalogue (fields per resource). */
  private parse(input: ApiPlanInput): ApiPlanInput {
    const parsed = ApiPlanInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new PublicApiRejectedError('invalid', 'The API plan could not be saved as written.', {
        fieldErrors: parsed.error.issues.map((issue) => ({
          field: issue.path.map(String).join('.'),
          code: issue.code,
          message: issue.message,
        })),
      });
    }
    return parsed.data;
  }
}
