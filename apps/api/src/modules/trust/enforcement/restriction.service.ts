/**
 * `RestrictionService` — the live enforcement state, read and written
 * (`TS-2`, feature map §31).
 *
 * It is both the `RESTRICTIONS` port other modules see and the thing
 * `RestrictionEligibilityHook` asks inside PDD §6 step 3. One class rather than
 * two, because there is exactly one question — "what is in force for this
 * account" — and two services would be two caches of one answer.
 *
 * ## It fails closed, in both directions
 *
 * An unreachable database answers **restricted**, for every kind. That is the
 * opposite of the notification throttle and the same as `FlagsService`, and the
 * reason is the one `restriction.port.ts` states: a restriction that stops
 * applying because a store was briefly unwell is the platform failing to
 * enforce a decision it made about somebody who was harming people. The cost is
 * that a database outage stops event creation and messaging for *everybody* —
 * which is an outage, loudly, rather than a silent safety failure. Logged at
 * `error` so an operator sees which it is.
 *
 * `RestrictionEligibilityHook` gets this for free: `ModeEligibilityRegistry`
 * turns a throwing hook into a denial, so this service could equally throw
 * there. It returns `true` explicitly instead, so that the two callers — a
 * registry that catches and a port that does not — behave identically.
 *
 * ## There is no cache
 *
 * `liveKinds` is one indexed statement against a partial index, and the row
 * count per account is at most three. A Redis cache would add an invalidation
 * path between "the moderator lifted it" and "the account can message again",
 * and a restriction that outlived its lifting by a TTL is the failure mode
 * nobody would forgive. `entitlement_cache` exists because a plan resolution is
 * several joins; this is not.
 */

import { Injectable, Logger } from '@nestjs/common';
import { RESTRICTION_KINDS, type RestrictionKind } from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { RestrictionStore, type ImposeRestrictionInput } from './restriction.store.js';
import type { RestrictionsPort } from './restriction.port.js';

@Injectable()
export class RestrictionService implements RestrictionsPort {
  private readonly logger = new Logger(RestrictionService.name);

  constructor(private readonly store: RestrictionStore) {}

  async isRestricted(userId: string, kind: RestrictionKind): Promise<boolean> {
    return (await this.liveKinds(userId)).includes(kind);
  }

  async liveKinds(userId: string): Promise<readonly RestrictionKind[]> {
    try {
      return await this.store.liveKinds(userId);
    } catch (error) {
      this.logger.error(
        `could not read restrictions for ${userId}; treating the account as restricted in every way: ${messageOf(error)}`,
      );
      return RESTRICTION_KINDS;
    }
  }

  /** Imposed only by `EnforcementService`, inside its transaction. */
  async impose(input: ImposeRestrictionInput, manager: EntityManager): Promise<void> {
    await this.store.impose(input, manager);
  }

  /** Lifted by a moderator, or by an appeal that overturned the case. */
  async lift(
    userId: string,
    kind: RestrictionKind,
    liftedBy: string | null,
    manager?: EntityManager,
  ): Promise<boolean> {
    return this.store.lift(userId, kind, liftedBy, manager);
  }

  /** The console and the support dossier: the live rows with their reasons. */
  async live(userId: string): Promise<ReturnType<RestrictionStore['listLive']>> {
    return this.store.listLive(userId);
  }

  /** Everything ever imposed. Moderation history does not forget a lifted one. */
  async history(userId: string, limit: number): Promise<ReturnType<RestrictionStore['listAll']>> {
    return this.store.listAll(userId, limit);
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
