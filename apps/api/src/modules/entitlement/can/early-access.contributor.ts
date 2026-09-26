/**
 * TASK-092g · feature map §39 "Premium value drivers … early-access flags".
 *
 * Answers `FlagsService`'s `earlyAccess` targeting dimension: does this
 * caller's plan grant `early_access`? Through `EarlyAccessRegistry`, because
 * the flags module is step 1 of this module's own pipeline and cannot import it.
 *
 * Asked as a plain `can()` with nothing consumed. `early_access` gates on no
 * flag (nothing in `flag-keys.ts` lists it), so step 1 returns before it could
 * ask the flags module again — there is no loop to guard against. What the
 * flag context does not carry (roles, age) the key does not need: it is a
 * boolean perk, decided at the `plan` step.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { FlagContext } from '@jeiger/contracts';

import { EarlyAccessRegistry } from '../../flags/early-access.registry.js';
import { EntitlementResolver } from './entitlement-resolver.service.js';

@Injectable()
export class EarlyAccessContributor implements OnModuleInit {
  constructor(
    private readonly registry: EarlyAccessRegistry,
    private readonly resolver: EntitlementResolver,
  ) {}

  onModuleInit(): void {
    this.registry.register(async (context) => this.grants(context));
  }

  async grants(context: FlagContext): Promise<boolean> {
    if (context.userId === undefined) return false;
    const decision = await this.resolver.can(
      {
        userId: context.userId,
        ...(context.userType === undefined ? {} : { audience: context.userType }),
        ...(context.country === undefined ? {} : { country: context.country }),
        ...(context.city === undefined ? {} : { city: context.city }),
      },
      'early_access',
      { consume: false },
    );
    return decision.allowed;
  }
}
