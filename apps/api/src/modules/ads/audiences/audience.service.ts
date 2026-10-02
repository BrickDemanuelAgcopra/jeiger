/**
 * An organization's audiences (P101g · `ADS-3`; feature map §26 row 4
 * "Audiences"; ADR-145 §1).
 *
 * Saving and changing one asks the `ads_audiences` flag (seeded off) at the
 * act; reading and deleting never do — a switch turned off stops new
 * targeting, it does not strand what was written. A definition is checked
 * three ways: its shape by the contracts schema (the controller), its
 * locations against the organization's active locations, its retargeting
 * window against `ads.audiences.retargetingDays`, and every kind against what
 * this process can answer. The cap (`maxAudiencesPerOrganization`) is counted
 * under a per-organization advisory lock, so two creates cannot both pass it.
 *
 * An audience is deleted only while no campaign that is not completed or
 * cancelled names it: removing the targeting from a running campaign would
 * serve it to everybody, which is the opposite of what was bought.
 */

import { Injectable } from '@nestjs/common';
import {
  AdAudienceRulesSchema,
  audienceRulesProblems,
  type AdAudienceRule,
  type AdAudienceWrite,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { AdsRejectedError } from '../ads.errors.js';
import { AdSubjectsService } from '../campaigns/ad-subjects.service.js';
import { AudienceRuleRegistry } from './audience-rule.registry.js';
import { AUDIENCE_NAME_KEY, AudienceStore, type AudienceRow } from './audience.store.js';

@Injectable()
export class AudienceService {
  constructor(
    private readonly store: AudienceStore,
    private readonly registry: AudienceRuleRegistry,
    private readonly subjects: AdSubjectsService,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
  ) {}

  list(organizationId: string): Promise<AudienceRow[]> {
    return this.store.listOf(organizationId);
  }

  async get(organizationId: string, audienceId: string): Promise<AudienceRow> {
    const row = await this.store.find(audienceId);
    // Another organization's audience is the same 404 as none.
    if (row?.organizationId !== organizationId) {
      throw new AdsRejectedError('not_found', 'There is no such audience.');
    }
    return row;
  }

  async create(
    organizationId: string,
    actorId: string,
    write: AdAudienceWrite,
  ): Promise<AudienceRow> {
    await this.assertWritable(organizationId, write.rules);
    const { maxAudiencesPerOrganization } = await this.config.get('ads.audiences');
    const id = await this.named(() =>
      this.store.transaction(async (manager) => {
        await this.store.lockOrganization(manager, organizationId);
        if ((await this.store.countOf(manager, organizationId)) >= maxAudiencesPerOrganization) {
          throw new AdsRejectedError(
            'too_many_audiences',
            `An organization keeps at most ${String(maxAudiencesPerOrganization)} audiences.`,
            { max: maxAudiencesPerOrganization },
          );
        }
        return this.store.insert(manager, {
          organizationId,
          name: write.name,
          rules: write.rules,
          createdBy: actorId,
        });
      }),
    );
    return this.get(organizationId, id);
  }

  /** Rename or re-rule. A running campaign that names it is targeted by the new rules within one cache lifetime. */
  async update(
    organizationId: string,
    audienceId: string,
    write: AdAudienceWrite,
  ): Promise<AudienceRow> {
    await this.get(organizationId, audienceId);
    await this.assertWritable(organizationId, write.rules);
    const changed = await this.named(() =>
      this.store.transaction((manager) =>
        this.store.update(manager, organizationId, audienceId, write),
      ),
    );
    if (!changed) throw new AdsRejectedError('not_found', 'There is no such audience.');
    return this.get(organizationId, audienceId);
  }

  /** Never gated: deleting is not something a switched-off flag should prevent. */
  async delete(organizationId: string, audienceId: string): Promise<void> {
    await this.store.transaction(async (manager) => {
      const locked = await this.store.lock(manager, audienceId, 'update');
      if (locked?.organizationId !== organizationId) {
        throw new AdsRejectedError('not_found', 'There is no such audience.');
      }
      const using = await this.store.liveCampaignsNaming(manager, audienceId);
      if (using > 0) {
        throw new AdsRejectedError(
          'audience_in_use',
          'A campaign still targets this audience; cancel it or let it finish first.',
          { campaigns: using },
        );
      }
      await this.store.delete(manager, organizationId, audienceId);
    });
  }

  /**
   * A campaign is about to name this audience: it must be the organization's,
   * and audiences must be on. Locks the row `FOR SHARE` in the campaign's
   * transaction, so a delete cannot land between this check and the write.
   */
  async assertUsable(
    manager: EntityManager,
    organizationId: string,
    audienceId: string,
  ): Promise<void> {
    if (!(await this.flags.isOn('ads_audiences'))) {
      throw new AdsRejectedError('audiences_unavailable', 'Audiences are not available.');
    }
    const locked = await this.store.lock(manager, audienceId, 'share');
    if (locked?.organizationId !== organizationId) {
      throw new AdsRejectedError('not_found', 'There is no such audience.');
    }
  }

  /** The parsed rules of a stored audience, or `null` when they no longer parse. */
  static rulesOf(row: Pick<AudienceRow, 'rules'>): AdAudienceRule[] | null {
    const parsed = AdAudienceRulesSchema.safeParse(row.rules);
    return parsed.success ? parsed.data : null;
  }

  /** @throws AdsRejectedError `audiences_unavailable`, `enterprise_unavailable` or `invalid_rules` */
  private async assertWritable(
    organizationId: string,
    rules: readonly AdAudienceRule[],
  ): Promise<void> {
    if (!(await this.flags.isOn('ads_audiences'))) {
      throw new AdsRejectedError('audiences_unavailable', 'Audiences are not available.');
    }
    const organization = await this.subjects.organizationOf(organizationId);
    if (organization?.status !== 'active') {
      throw new AdsRejectedError(
        'enterprise_unavailable',
        'A suspended or closed organization does not advertise.',
      );
    }
    const { retargetingDays } = await this.config.get('ads.audiences');
    const problems = audienceRulesProblems(
      rules,
      await this.subjects.activeLocationIdsOf(organizationId),
      retargetingDays,
      this.registry.answeredKinds(),
    );
    if (problems.length > 0) {
      throw new AdsRejectedError('invalid_rules', 'Some rules cannot be saved.', {
        fieldErrors: Object.fromEntries(problems.map((problem) => [problem.field, [problem.code]])),
      });
    }
  }

  /** A second audience of the same name is `audience_name_taken`, not a 500. */
  private async named<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (isUniqueViolation(error, AUDIENCE_NAME_KEY)) {
        throw new AdsRejectedError(
          'audience_name_taken',
          'Another audience of this organization has that name.',
        );
      }
      throw error;
    }
  }
}

function isUniqueViolation(error: unknown, constraint: string): boolean {
  const driver = (error as { driverError?: { code?: unknown; constraint?: unknown } }).driverError;
  const code = (error as { code?: unknown }).code ?? driver?.code;
  const named = (error as { constraint?: unknown }).constraint ?? driver?.constraint;
  return code === '23505' && named === constraint;
}
