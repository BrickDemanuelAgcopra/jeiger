/**
 * A business's — since P100h, also a Pro Network's (q922) — API applications
 * (feature map §36 row 2: "applications … versions"; §27 "API").
 *
 * An owner may create one when `api.access` says it may hold credentials at
 * all (`ApiAccessService`), onto a tier that is on sale, pinned to a version
 * `api.supported_versions` lists — and no more than
 * `public_api.applications_max_per_business` (a network's cap too: the key
 * predates networks, and one cap per owner is the rule), counted under a
 * per-owner advisory lock (P44: a row lock cannot protect a count). An application is
 * never deleted: its usage is billing evidence, and a suspended application is
 * what an administrator's "stop this integration" looks like.
 *
 * Suspension and reinstatement are the administrator's (audited); the owner
 * revokes credentials instead, which is the lever that belongs to them.
 */

import { Injectable } from '@nestjs/common';
import type { ApiApplication, ApiApplicationInput } from '@jeiger/contracts';

import { AuditService } from '../../../config/audit.service.js';
import { ConfigStore } from '../../../config/config-store.service.js';
import { ApiAccessService } from '../access/api-access.service.js';
import { AUDIT_ACTION, AUDIT_ENTITY } from '../public-api.constants.js';
import { PublicApiRejectedError, accessDenied } from '../public-api.errors.js';
import { PublicApiStore } from '../public-api.store.js';
import type { ApiApplicationRow, ApiOwner } from '../public-api.types.js';
import { ownerKey, ownsRow } from '../public-api.owner.js';
import { toApiApplication } from '../public-api.views.js';

@Injectable()
export class ApplicationService {
  constructor(
    private readonly store: PublicApiStore,
    private readonly access: ApiAccessService,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
  ) {}

  async list(owner: ApiOwner): Promise<ApiApplication[]> {
    return (await this.store.applicationsOf(owner)).map(toApiApplication);
  }

  /**
   * One application **of this owner** — another owner's is the same 404 as
   * none, and a network's is never a business's though both ids are uuids.
   */
  async owned(owner: ApiOwner, applicationId: string): Promise<ApiApplicationRow> {
    const row = await this.store.findApplication(applicationId);
    if (row === null || !ownsRow(owner, row)) {
      throw new PublicApiRejectedError('not_found', 'There is no such API application.');
    }
    return row;
  }

  async create(
    owner: ApiOwner,
    input: ApiApplicationInput,
    actorId: string,
  ): Promise<ApiApplication> {
    await this.assertAccess(owner);
    await this.assertPlanOnSale(input.apiPlanId);
    await this.assertVersion(input.apiVersion);
    const max = await this.config.get('public_api.applications_max_per_business');

    return this.store.transaction(async (manager) => {
      await this.store.lockScope(`api-applications:${ownerKey(owner)}`, manager);
      if ((await this.store.countApplications(owner, manager)) >= max) {
        throw new PublicApiRejectedError(
          'limit_reached',
          `A ${owner.type} may hold ${String(max)} API applications.`,
          { max },
        );
      }
      const row = await this.store.insertApplication(
        {
          owner,
          apiPlanId: input.apiPlanId,
          name: input.name,
          description: input.description,
          apiVersion: input.apiVersion,
          createdBy: actorId,
        },
        manager,
      );
      return toApiApplication(row);
    });
  }

  /**
   * Rename, re-describe, move to another tier or another version. Moving tier
   * needs the new one on sale; keeping a retired tier is allowed (it is what
   * the application already has).
   */
  async update(
    owner: ApiOwner,
    applicationId: string,
    input: ApiApplicationInput,
  ): Promise<ApiApplication> {
    const current = await this.owned(owner, applicationId);
    if (input.apiPlanId !== current.apiPlanId) await this.assertPlanOnSale(input.apiPlanId);
    if (input.apiVersion !== current.apiVersion) await this.assertVersion(input.apiVersion);
    return this.store.transaction(async (manager) => {
      const locked = await this.store.lockApplication(applicationId, manager);
      if (locked === null) {
        throw new PublicApiRejectedError('not_found', 'There is no such API application.');
      }
      return toApiApplication(
        await this.store.updateApplication(
          applicationId,
          {
            apiPlanId: input.apiPlanId,
            name: input.name,
            description: input.description,
            apiVersion: input.apiVersion,
          },
          manager,
        ),
      );
    });
  }

  /* ------------------------------------------------------------ administrator */

  async suspend(
    applicationId: string,
    reason: string,
    actorId: string,
    now = new Date(),
  ): Promise<ApiApplication> {
    return this.store.transaction(async (manager) => {
      const before = await this.store.lockApplication(applicationId, manager);
      if (before === null) {
        throw new PublicApiRejectedError('not_found', 'There is no such API application.');
      }
      if (before.status === 'suspended') {
        throw new PublicApiRejectedError('wrong_state', 'The application is already suspended.');
      }
      const row = await this.store.setApplicationStatus(
        applicationId,
        { reason, at: now },
        manager,
      );
      await this.audit.record(
        {
          actorId,
          action: AUDIT_ACTION.applicationSuspend,
          entityType: AUDIT_ENTITY.application,
          entityId: applicationId,
          before: { status: before.status },
          after: { status: row.status, reason },
        },
        manager,
      );
      return toApiApplication(row);
    });
  }

  async reinstate(applicationId: string, actorId: string): Promise<ApiApplication> {
    return this.store.transaction(async (manager) => {
      const before = await this.store.lockApplication(applicationId, manager);
      if (before === null) {
        throw new PublicApiRejectedError('not_found', 'There is no such API application.');
      }
      if (before.status !== 'suspended') {
        throw new PublicApiRejectedError('wrong_state', 'The application is not suspended.');
      }
      const row = await this.store.setApplicationStatus(applicationId, null, manager);
      await this.audit.record(
        {
          actorId,
          action: AUDIT_ACTION.applicationReinstate,
          entityType: AUDIT_ENTITY.application,
          entityId: applicationId,
          before: { status: before.status, reason: before.suspendedReason },
          after: { status: row.status },
        },
        manager,
      );
      return toApiApplication(row);
    });
  }

  /* ---------------------------------------------------------------- guards */

  async assertAccess(owner: ApiOwner): Promise<void> {
    const decision = await this.access.decide(owner);
    if (!decision.allowed) throw accessDenied(owner.type, decision.reason, decision.upgradePath);
  }

  private async assertPlanOnSale(planId: string): Promise<void> {
    const plan = await this.store.findPlan(planId);
    if (plan?.status !== 'active') {
      throw new PublicApiRejectedError('plan_unavailable', 'That API plan is not on sale.');
    }
  }

  private async assertVersion(version: string): Promise<void> {
    const supported = await this.config.get('api.supported_versions');
    if (!supported.includes(version)) {
      throw new PublicApiRejectedError(
        'version_unsupported',
        `Version ${version} is not served. Served: ${supported.join(', ')}.`,
        { supported },
      );
    }
  }
}
