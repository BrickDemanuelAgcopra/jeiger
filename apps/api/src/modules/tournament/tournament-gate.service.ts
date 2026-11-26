/**
 * Every capability question the tournament module asks, in one place (`TRN-1`;
 * TASK-244b, PDD §8.14 "Gating", PRD §12 q1355, q1358).
 *
 * - **Starting something** (create, edit a draft, add a division, publish) is
 *   `tournament.create` — on the route through `@Requires`, and again here where
 *   the route spends a different key (publish spends `tournaments.per_month`).
 * - **Running a published tournament** (registration, the draw, seeds, staff)
 *   carries no `@Requires()`: `assertMayRun` asks `tournament.create` and lets a
 *   `plan` refusal through when the tournament holds a **completion grant**
 *   (`completion_grant_at`, written at publish). Every other refusal — the flag,
 *   geo, mode, role — still refuses, so switching tournaments off stops them.
 * - **Limits** (`tournament.max_entrants`, `tournament.divisions_max`) are read
 *   off an allowed decision; `null` is unlimited.
 * - **The sport** is its own flag beside `tournaments` (q1361), asked with
 *   `FlagsService.isOn` because it gates no feature key.
 *
 * Every refusal is a `TournamentRejectedError('capability', …)` carrying the
 * pipeline's own reason, `RequiresGuard`'s shape.
 */

import { Injectable } from '@nestjs/common';
import {
  TOURNAMENT_SPORT_FLAGS,
  type Decision,
  type FeatureKey,
  type FlagContext,
  type FlagKey,
  type TournamentSport,
} from '@jeiger/contracts';

import type { EntitlementContext } from '../entitlement/can/entitlement-context.js';
import { EntitlementResolver } from '../entitlement/can/entitlement-resolver.service.js';
import { FlagsService } from '../flags/flags.service.js';
import { TournamentRejectedError } from './tournament.errors.js';

/** Who is acting, with what the pipeline and the flags are told about them. */
export interface TournamentActor {
  readonly userId: string;
  readonly entitlement: EntitlementContext;
  readonly flags: FlagContext;
}

export function capabilityRefusal(
  featureKey: FeatureKey,
  decision: Decision,
): TournamentRejectedError {
  const denied = decision.allowed ? undefined : decision;
  return new TournamentRejectedError('capability', 'You do not have access to this capability.', {
    featureKey,
    reason: denied?.reason,
    ...(denied?.upgradePath === undefined ? {} : { upgradePath: denied.upgradePath }),
    ...(denied?.resetsAt === undefined ? {} : { resetsAt: denied.resetsAt }),
  });
}

@Injectable()
export class TournamentGate {
  constructor(
    private readonly resolver: EntitlementResolver,
    private readonly flags: FlagsService,
  ) {}

  /** Refuse unless `can(key)` allows; answers the allowed decision. */
  async assertCan(actor: TournamentActor, featureKey: FeatureKey): Promise<Decision> {
    const decision = await this.resolver.can(actor.entitlement, featureKey, { consume: false });
    if (!decision.allowed) throw capabilityRefusal(featureKey, decision);
    return decision;
  }

  /** A `limit` key's ceiling for this actor (`null`: unlimited); refuses when not granted. */
  async limitOf(actor: TournamentActor, featureKey: FeatureKey): Promise<number | null> {
    const decision = await this.assertCan(actor, featureKey);
    return decision.allowed ? (decision.entitlement?.limit ?? null) : null;
  }

  /**
   * The run routes' gate: `tournament.create`, or — when only the plan step
   * refused — a completion grant on this tournament (q1358).
   */
  async assertMayRun(
    actor: TournamentActor,
    tournament: { readonly completionGrantAt: Date | null },
  ): Promise<void> {
    const decision = await this.resolver.can(actor.entitlement, 'tournament.create', {
      consume: false,
    });
    if (decision.allowed) return;
    if (decision.reason === 'plan' && tournament.completionGrantAt !== null) return;
    throw capabilityRefusal('tournament.create', decision);
  }

  /** Whether tournaments, and this sport's, are on for this caller. */
  async sportIsOn(sport: TournamentSport, flags: FlagContext): Promise<boolean> {
    const sportFlag = TOURNAMENT_SPORT_FLAGS[sport];
    if (sportFlag === undefined) return false;
    const [general, specific] = await Promise.all([
      this.flags.isOn('tournaments', flags),
      this.flags.isOn(sportFlag, flags),
    ]);
    return general && specific;
  }

  /**
   * TASK-248: whether tournaments and one of their own capability flags
   * (`tournaments_swiss`, `tournaments_circuits`, `tournaments_offline_scoring`) are on.
   */
  async featureIsOn(flag: FlagKey, flags: FlagContext): Promise<boolean> {
    const [general, specific] = await Promise.all([
      this.flags.isOn('tournaments', flags),
      this.flags.isOn(flag, flags),
    ]);
    return general && specific;
  }

  /** {@link featureIsOn}, refused at `flag` in the pipeline's shape. */
  async assertFeatureOn(actor: TournamentActor, flag: FlagKey): Promise<void> {
    if (await this.featureIsOn(flag, actor.flags)) return;
    throw new TournamentRejectedError('capability', 'You do not have access to this capability.', {
      featureKey: 'tournament.create',
      reason: 'flag',
      flag,
    });
  }

  /** An organizer's sport check: refused at `flag` in the pipeline's shape. */
  async assertSportOn(actor: TournamentActor, sport: TournamentSport): Promise<void> {
    if (await this.sportIsOn(sport, actor.flags)) return;
    throw new TournamentRejectedError('capability', 'You do not have access to this capability.', {
      featureKey: 'tournament.create',
      reason: 'flag',
      sport,
    });
  }
}
