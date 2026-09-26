/**
 * TASK-092g · feature map §39 "early-access flags" (`PLAN-2`).
 *
 * A flag targeted `earlyAccess: true` is on for a caller whose plan grants the
 * `early_access` feature key. Whether it does is the entitlement module's
 * answer, and the entitlement module already depends on this one (`can()`
 * step 1 asks `allowsFeature`) — so the answer arrives through a registry here
 * that it fills in its own `onModuleInit`, never an import back.
 *
 * Asked **lazily**: `FlagsService` consults it only for a flag whose targeting
 * names the dimension and only for a signed-in caller, so the thousands of
 * evaluations that never mention early access cost nothing. A resolver that is
 * absent or throws is "no" — a dimension the context cannot answer does not
 * match (P08), which is the direction a pre-release feature should fail.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { FlagContext } from '@jeiger/contracts';

export type EarlyAccessResolver = (context: FlagContext) => Promise<boolean>;

@Injectable()
export class EarlyAccessRegistry {
  private readonly logger = new Logger(EarlyAccessRegistry.name);
  private resolver: EarlyAccessResolver | null = null;

  register(resolver: EarlyAccessResolver): void {
    this.resolver = resolver;
  }

  async resolve(context: FlagContext): Promise<boolean> {
    if (this.resolver === null || context.userId === undefined) return false;
    try {
      return await this.resolver(context);
    } catch (error) {
      this.logger.warn(
        `early access could not be resolved for ${context.userId}; treated as not granted: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }
}
