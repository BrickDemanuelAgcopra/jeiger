/**
 * The dating module's staging seed: it writes nothing, on purpose
 * (P66 · `DATE-1`; PRD §12 q7, q372).
 *
 * `dating.daily_like_quota` has no default and no documented value, and a
 * number seeded here would be "the first place anybody looks for the real
 * number" — the argument `EntitlementStagingSeedContributor` makes about a
 * matrix cell. Staging does not need it: that seed grants every consumer key
 * at its most permissive value, so every staging dater holds
 * `dating.likes.unlimited` and the ceiling is never read. What this
 * contributor does is say so in the seed report, where an operator who wants
 * to exercise the quota will look.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { StagingSeedRegistry } from '../../../infra/staging-seed/staging-seed.registry.js';
import type {
  StagingSeedContributor,
  StagingSeedOutcome,
} from '../../../infra/staging-seed/staging-seed.types.js';

@Injectable()
export class DatingStagingSeedContributor implements StagingSeedContributor, OnModuleInit {
  readonly name = 'dating';
  readonly order = 70;

  constructor(private readonly registry: StagingSeedRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async seed(): Promise<StagingSeedOutcome> {
    return {
      written: { config: 0 },
      deferred: {
        'dating.daily_like_quota':
          'no documented value (PRD §12 q7); staging daters hold dating.likes.unlimited from the ' +
          'entitlement seed, so the ceiling is never read — write a /admin/config row to exercise it',
        // P67.
        'match.extend_limit':
          'no documented value (PRD §12 q7); extends are refused 503 unconfigured until a ' +
          '/admin/config row exists',
        'match.expiring_notice_hours':
          'no documented offset (PRD §12 q383); no "expiring match" notice is sent until a ' +
          '/admin/config row exists',
        // P68.
        'dating.spotlight_minutes':
          'no documented duration (PRD §12 q390); Spotlights are refused 503 unconfigured until ' +
          'both Spotlight rows exist',
        'dating.spotlight_multiplier':
          'no documented multiplier (PRD §12 q390); Spotlights are refused 503 unconfigured until ' +
          'both Spotlight rows exist',
      },
    };
  }
}
