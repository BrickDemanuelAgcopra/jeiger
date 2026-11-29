/**
 * The region's mandatory photo verification as a `can()` hook — PDD §6 step 3
 * (`VER-1`; P70 · TASK-070).
 *
 * The fourth contributor to `ModeEligibilityRegistry`, after Date Mode,
 * category and restriction. It claims the keys Date Mode claims plus the date
 * capabilities that no longer need the switch (`DATE_VERIFICATION_GATED_KEYS`,
 * TASK-250), because the rule is a precondition of dating at all:
 * where `photo_verification_required` is on, a dater without `photo_verified`
 * is refused every one of them with `deny('mode')` — and the registry names
 * this hook's mode, `verification`, so a client says "verify your photos"
 * rather than "turn Date Mode on" to somebody whose mode is already on.
 *
 * **An anonymous caller is not refused here.** Date Mode's own hook already
 * refuses them on the same keys; answering "not eligible" twice would only
 * change which mode the log names.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { FeatureKey, UserMode } from '@jeiger/contracts';

import { ModeEligibilityRegistry } from '../../entitlement/mode/mode-eligibility.registry.js';
import type {
  ModeEligibilityContext,
  ModeEligibilityHook,
} from '../../entitlement/mode/mode-eligibility.types.js';
import { DateModeVerificationRule } from './date-mode-verification.rule.js';
import { DATE_VERIFICATION_GATED_KEYS } from './dating-mode.hook.js';

@Injectable()
export class VerificationModeHook implements ModeEligibilityHook, OnModuleInit {
  readonly mode: UserMode = 'verification';
  readonly gates = DATE_VERIFICATION_GATED_KEYS;

  constructor(
    private readonly registry: ModeEligibilityRegistry,
    private readonly rule: DateModeVerificationRule,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async eligible(_featureKey: FeatureKey, context: ModeEligibilityContext): Promise<boolean> {
    if (context.userId === undefined) return true;
    return !(await this.rule.blocks(context.userId, {
      ...(context.country === undefined ? {} : { country: context.country }),
      ...(context.city === undefined ? {} : { city: context.city }),
    }));
  }
}
