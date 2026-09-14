/**
 * Which schemes an event may offer, and the catalogue console behind them
 * (`CS-1`, `CS-2`, `EVT-7`; feature map §12, "scheme catalog CRUD", "RPS toggle
 * per region/plan").
 *
 * A scheme is offered when **all three** hold, checked in this order:
 *
 * 1. **the row is enabled** for the event's kind;
 * 2. **the region matches** — `enabled_regions` is empty (everywhere), or it
 *    names the caller's country. A caller whose country the request did not
 *    establish does not match a non-empty list: the flags rule, "a dimension
 *    the context cannot answer does not match";
 * 3. **the capability holds** — a row with a `feature_key` is asked through the
 *    same `EntitlementResolver` the guard uses, as a peek. Which *plans* carry
 *    `rps.challenge` is the entitlement matrix's answer; nothing here, and no
 *    column, names a plan (ADR-053 §2).
 *
 * The region list is data an administrator writes, compared against a country
 * the server established — the code never names a country.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  DATE_EVENT_PARTY_SIZE,
  isFeatureKey,
  schemeHidesCostInputs,
  schemeTakesPercentages,
  TWO_PARTY_SCHEMES,
  type CostShareEventType,
  type CostShareScheme,
  type CostShareSchemeAdminPatch,
  type CostShareSchemeOption,
  type DenyDecision,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import { CostShareRejectedError } from '../costshare-errors.js';
import { CostShareStore } from '../cost-share.store.js';
import type { CostShareSchemeRow } from '../entities/cost-share.entity.js';

export const COST_SHARE_AUDIT_ACTIONS = { schemeUpdate: 'costshare.scheme.update' } as const;
export const COST_SHARE_ENTITY_TYPES = { scheme: 'cost_share_scheme' } as const;

@Injectable()
export class SchemeCatalogService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: CostShareStore,
    private readonly resolver: EntitlementResolver,
    private readonly audit: AuditService,
  ) {}

  /** The schemes this caller may choose for an event of this kind, in catalogue order. */
  async offered(
    eventType: CostShareEventType,
    context: EntitlementContext,
  ): Promise<CostShareSchemeRow[]> {
    const offered: CostShareSchemeRow[] = [];
    for (const row of await this.store.schemesFor(eventType)) {
      // Sequential: a handful of rows, and each capability peek may touch Redis.
      // oxlint-disable-next-line no-await-in-loop
      if ((await this.availability(row, context)) === 'offered') offered.push(row);
    }
    return offered;
  }

  /**
   * The row for a chosen scheme, or a refusal.
   *
   * A disabled, out-of-region or uncatalogued scheme is a field error on
   * `scheme` — the form offered something it should not have. A capability the
   * caller lacks is a 403 in the pipeline's shape, so the client renders an
   * upgrade prompt rather than a red field.
   */
  async resolve(
    eventType: CostShareEventType,
    code: CostShareScheme,
    context: EntitlementContext,
  ): Promise<CostShareSchemeRow> {
    const row = await this.store.schemeByCode(eventType, code);
    const availability = row === undefined ? 'unavailable' : await this.availability(row, context);
    if (row === undefined || availability === 'unavailable') {
      throw new CostShareRejectedError('invalid', 'That cost-sharing scheme is not available.', {
        errors: [
          {
            field: 'scheme',
            code: 'scheme_unavailable',
            message: 'That cost-sharing scheme is not offered for this event.',
          },
        ],
      });
    }
    if (availability !== 'offered') {
      throw new CostShareRejectedError('capability', 'You do not have access to this capability.', {
        featureKey: row.featureKey,
        reason: availability.reason,
        ...(availability.upgradePath === undefined
          ? {}
          : { upgradePath: availability.upgradePath }),
        ...(availability.resetsAt === undefined ? {} : { resetsAt: availability.resetsAt }),
      });
    }
    return row;
  }

  /*
   * -------------------------------------------------------------------- admin
   */

  async list(): Promise<CostShareSchemeRow[]> {
    return this.store.allSchemes();
  }

  async update(
    actorId: string,
    schemeId: string,
    patch: CostShareSchemeAdminPatch,
  ): Promise<CostShareSchemeRow> {
    return this.dataSource.transaction(async (manager) => {
      const before = await this.store.schemeById(schemeId, manager);
      if (before === undefined) throw new CostShareRejectedError('not_found', 'No such scheme.');

      const after = await this.store.updateScheme(
        schemeId,
        {
          ...(patch.label === undefined ? {} : { label: patch.label }),
          ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
          ...(patch.enabledRegions === undefined
            ? {}
            : { enabledRegions: [...new Set(patch.enabledRegions)].toSorted() }),
          ...(patch.position === undefined ? {} : { position: patch.position }),
          ...(patch.featureKey === undefined ? {} : { featureKey: patch.featureKey }),
          updatedBy: actorId,
        },
        manager,
      );
      if (after === undefined) throw new CostShareRejectedError('not_found', 'No such scheme.');

      await this.audit.record(
        {
          actorId,
          action: COST_SHARE_AUDIT_ACTIONS.schemeUpdate,
          entityType: COST_SHARE_ENTITY_TYPES.scheme,
          entityId: schemeId,
          before: projectScheme(before),
          after: projectScheme(after),
        },
        manager,
      );
      return after;
    });
  }

  private async availability(
    row: CostShareSchemeRow,
    context: EntitlementContext,
  ): Promise<'offered' | 'unavailable' | DenyDecision> {
    if (!row.enabled) return 'unavailable';
    if (row.enabledRegions.length > 0) {
      if (context.country === undefined || !row.enabledRegions.includes(context.country)) {
        return 'unavailable';
      }
    }
    if (row.featureKey === null) return 'offered';
    // A key the catalogue no longer knows cannot be held by anybody.
    if (!isFeatureKey(row.featureKey)) return 'unavailable';
    const decision = await this.resolver.can(context, row.featureKey, { consume: false });
    return decision.allowed ? 'offered' : decision;
  }
}

export function toSchemeOption(row: CostShareSchemeRow): CostShareSchemeOption {
  return {
    id: row.id,
    eventType: row.eventType,
    code: row.code,
    label: row.label,
    position: row.position,
    hidesCostInputs: schemeHidesCostInputs(row.code),
    takesPercentages: schemeTakesPercentages(row.code),
    partySize:
      row.eventType === 'date' || (TWO_PARTY_SCHEMES as readonly string[]).includes(row.code)
        ? DATE_EVENT_PARTY_SIZE
        : null,
  };
}

function projectScheme(row: CostShareSchemeRow): Record<string, unknown> {
  return {
    eventType: row.eventType,
    code: row.code,
    label: row.label,
    position: row.position,
    enabled: row.enabled,
    enabledRegions: row.enabledRegions,
    featureKey: row.featureKey,
  };
}
