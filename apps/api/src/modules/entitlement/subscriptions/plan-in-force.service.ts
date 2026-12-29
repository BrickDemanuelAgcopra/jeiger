/**
 * The `PLAN_IN_FORCE` implementation — see the port for the rule.
 *
 * Two reads, the matrix's own statuses (`trialing`, `active`, `grace` entitle)
 * and its own "`ends_at` in the future" test, so the plan a charge is attributed
 * to is a plan the account was actually entitled by at that instant.
 *
 * With no `at`, "now" is PostgreSQL's `now()`, not this process's clock — the
 * matrix's reason: `created_at` was stamped by the database, and a replica whose
 * clock trails it would find a subscription created a moment ago "not yet
 * started" and attribute the charge to the free plan.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { listingAddOnPlanIds, type FeatureAudience, type FeatureKey } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { EntitlementMatrixService } from '../matrix/entitlement-matrix.service.js';
import type { PlanInForcePort } from './plan-in-force.port.js';

@Injectable()
export class PlanInForceService implements PlanInForcePort {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly matrix: EntitlementMatrixService,
  ) {}

  async grantsFeature(planId: string, featureKey: FeatureKey): Promise<boolean> {
    return this.matrix.planGrants(planId, featureKey);
  }

  async planInForce(
    userId: string,
    audiences: readonly FeatureAudience[],
    at?: Date,
  ): Promise<string | null> {
    if (audiences.length === 0) return null;

    const subscribed = await this.dataSource.query<{ plan_id: string }[]>(
      `SELECT us.plan_id
         FROM user_subscriptions us
         JOIN plans p ON p.id = us.plan_id
        WHERE us.user_id = $1
          -- TASK-324: an add-on bought for one listing is not the account's plan.
          AND us.business_id IS NULL
          AND p.audience = ANY($2::text[])
          AND us.status IN ('trialing', 'active', 'grace')
          AND us.created_at <= COALESCE($3::timestamptz, now())
          AND (us.ends_at IS NULL OR us.ends_at > COALESCE($3::timestamptz, now()))
        ORDER BY us.created_at DESC, us.id
        LIMIT 1`,
      [userId, [...audiences], at ?? null],
    );
    if (subscribed[0] !== undefined) return subscribed[0].plan_id;

    // The first listed audience that has a default wins, in the list's order.
    const defaults = await this.dataSource.query<{ id: string; audience: FeatureAudience }[]>(
      `SELECT id, audience
         FROM plans
        WHERE is_default AND status = 'active' AND audience = ANY($1::text[])`,
      [[...audiences]],
    );
    for (const audience of audiences) {
      const found = defaults.find((row) => row.audience === audience);
      if (found !== undefined) return found.id;
    }
    return null;
  }

  async listingAddOnPlanIds(audience: FeatureAudience): Promise<string[]> {
    const rows = await this.dataSource.query<
      { id: string; audience: string; status: string; is_default: boolean; addons_json: string[] }[]
    >(`SELECT id, audience, status, is_default, addons_json FROM plans WHERE audience = $1`, [
      audience,
    ]);
    return listingAddOnPlanIds(
      rows.map((row) => ({
        id: row.id,
        audience: row.audience,
        status: row.status,
        isDefault: row.is_default,
        addons: row.addons_json,
      })),
      audience,
    );
  }

  async audienceOf(planId: string): Promise<FeatureAudience | null> {
    const rows = await this.dataSource.query<{ audience: FeatureAudience }[]>(
      `SELECT audience FROM plans WHERE id = $1`,
      [planId],
    );
    return rows[0]?.audience ?? null;
  }
}
