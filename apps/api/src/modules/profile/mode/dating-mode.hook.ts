/**
 * Date Mode as a `can()` hook — PDD §6 step 3 (`AUTH-5`).
 *
 * The P11 prompt names the capabilities: "Date Mode required for `dating.*`,
 * `event.create.date`, `rps.challenge`". `DATE_MODE_GATED_KEYS` is that
 * sentence, resolved against `FEATURE_KEYS` so that a key renamed in the
 * catalogue is a compile error here rather than a gate that quietly stopped
 * applying. The `dating.*` half is derived by prefix for the same reason: a
 * dating capability added by P65 or P68 is gated the day it is catalogued, with
 * nothing to remember.
 *
 * **Registering is this class's whole job.** It owns no data — the answer comes
 * from `DatingModeService` — and it is a separate file from that service so
 * that the *list of gated capabilities* is reviewable on its own. Widening it
 * is a product decision; the toggle's mechanics are not.
 *
 * **An anonymous caller is not eligible.** `can()` answers for logged-out
 * visitors too, and Date Mode is a property of an account. Treating "no user"
 * as eligible would make the gate something anyone could pass by not signing
 * in.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { FEATURE_KEYS, type FeatureKey, type UserMode } from '@jeiger/contracts';

import { ModeEligibilityRegistry } from '../../entitlement/mode/mode-eligibility.registry.js';
import type {
  ModeEligibilityContext,
  ModeEligibilityHook,
} from '../../entitlement/mode/mode-eligibility.types.js';
import { DatingModeService } from '../dating-mode.service.js';

/**
 * Every capability Date Mode gates.
 *
 * `dating.*` by prefix, plus the two the prompt names individually. Typed as
 * `FeatureKey[]` so an entry that is not catalogued does not compile.
 */
export const DATE_MODE_GATED_KEYS: readonly FeatureKey[] = [
  ...FEATURE_KEYS.filter((key) => key.startsWith('dating.')),
  'event.create.date',
  'rps.challenge',
];

@Injectable()
export class DatingModeHook implements ModeEligibilityHook, OnModuleInit {
  readonly mode: UserMode = 'dating';
  readonly gates = DATE_MODE_GATED_KEYS;

  constructor(
    private readonly registry: ModeEligibilityRegistry,
    private readonly datingMode: DatingModeService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  /** `featureKey` is unused: every key this hook claims asks the same question. */
  async eligible(_featureKey: FeatureKey, context: ModeEligibilityContext): Promise<boolean> {
    if (context.userId === undefined) return false;
    return this.datingMode.isEnabled(context.userId);
  }
}
