/**
 * A restriction as a `can()` hook — PDD §6 step 3 (`TS-2`).
 *
 * The third contributor to `ModeEligibilityRegistry`, after Date Mode (P11) and
 * per-category eligibility (P16), and the one whose placement in the pipeline
 * is doing the most work.
 *
 * **Why step 3 and not step 5.** `DENY_REASONS` is closed by PDD §6, so a
 * restriction has to borrow one of the six. `role` would be wrong — the account
 * holds no role and gained none — and `plan` would be actively harmful: step 4
 * is the first step whose denial carries an `upgradePath`, so an account
 * restricted for harassment would be shown a *buy this* prompt. Step 3 is
 * "mode", which PDD describes as a property of the caller or the subject that
 * decides whether a capability applies at all. That is exactly what a
 * restriction is, and it runs before the money.
 *
 * **Why the gate list comes from the contracts catalogue.**
 * `RESTRICTED_FEATURE_KEYS` is derived from `RESTRICTION_GATES`, which is the
 * one place a restriction kind is mapped to the keys it refuses. A list written
 * here would be a second copy, and the copy that got forgotten would be a
 * restriction that quietly stopped applying to a capability somebody renamed.
 *
 * **An anonymous caller is not restricted.** The registry's own contract makes
 * an unanswerable hook deny, but "no user" is answerable here and the answer is
 * *eligible*: a logged-out visitor asking whether the "Create an event" button
 * exists is not a restricted account, and denying them would make the button
 * disappear for everybody who is not signed in. The plan step refuses them a
 * line later, with the reason that is actually true.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  RESTRICTED_FEATURE_KEYS,
  RESTRICTION_GATES,
  RESTRICTION_KINDS,
  type FeatureKey,
  type UserMode,
} from '@jeiger/contracts';

import { ModeEligibilityRegistry } from '../../entitlement/mode/mode-eligibility.registry.js';
import type {
  ModeEligibilityContext,
  ModeEligibilityHook,
} from '../../entitlement/mode/mode-eligibility.types.js';
import { RestrictionService } from './restriction.service.js';

@Injectable()
export class RestrictionEligibilityHook implements ModeEligibilityHook, OnModuleInit {
  readonly mode: UserMode = 'restriction';
  readonly gates = RESTRICTED_FEATURE_KEYS;

  constructor(
    private readonly registry: ModeEligibilityRegistry,
    private readonly restrictions: RestrictionService,
  ) {}

  onModuleInit(): void {
    // A hook whose gate list is empty would claim nothing and cost a log line
    // saying so. It cannot be empty today — `event.create.*` is in it — but a
    // future edit to `RESTRICTION_GATES` that emptied it should not leave a
    // registration that answers about nothing.
    if (this.gates.length > 0) this.registry.register(this);
  }

  async eligible(featureKey: FeatureKey, context: ModeEligibilityContext): Promise<boolean> {
    if (context.userId === undefined) return true;

    const live = await this.restrictions.liveKinds(context.userId);
    if (live.length === 0) return true;

    /*
     * A key is refused when *any* live restriction gates it. The loop is over
     * the catalogued kinds rather than over `live` so the mapping is read in
     * one direction only — from `RESTRICTION_GATES`, which is the source of
     * truth — and so a kind that appears in the database and not in the
     * catalogue cannot silently gate nothing.
     */
    return !RESTRICTION_KINDS.some(
      (kind) =>
        live.includes(kind) &&
        (RESTRICTION_GATES[kind] as readonly FeatureKey[]).includes(featureKey),
    );
  }
}
