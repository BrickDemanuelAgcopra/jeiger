/* oxlint-disable no-await-in-loop -- three sequential writes, each of which
   takes a row lock; firing them at the pool together would serialise anyway. */
/**
 * PDD §19 step 1's flag states, stated rather than assumed (`FLAG-1`).
 *
 * P41 · TASK-041a.
 *
 * PDD §19 step 1 is one sentence and it is the whole of this file: "Ship Phase 1
 * with `date_events`, `rps_challenge`, `gift_this` flags **off**; masonry behind
 * `masonry_home_v2` at 10% → 100%."
 *
 * ## Why write rows that `insertFlagDefaults` has already seeded off
 *
 * `insertFlagDefaults` writes every catalogued flag `disabled`, so the three
 * "off" flags are *already* off and this could do nothing. It writes them anyway,
 * for one reason: **staging is long-lived and flags are what people toggle in
 * it.** Somebody turning `date_events` on to look at a half-built form is the
 * expected use of a staging environment, and the release after that must put the
 * environment back to the state the requirement names rather than inheriting a
 * left-over experiment. `db:seed`'s `ON CONFLICT DO NOTHING` cannot do that; this
 * can, because a staging flag state is a fixture rather than an administrator
 * decision.
 *
 * That is also the reason this contributor exists at all instead of a line in
 * `insertFlagDefaults`: in **production** a flag state *is* an administrator
 * decision, and a deploy that reset it would un-launch a feature.
 *
 * ## `masonry_home_v2` is not written at all (TASK-117a, part 4)
 *
 * Until 2026-10-20 this seed also put `masonry_home_v2` at `rollout 0%` on every
 * staging release, as the starting state of PDD §19's 10% → 100% rollout. The
 * home page is now the masonry (TASK-117a), so that reset switched staging's
 * home back to the fallback on every deploy, and whoever had turned it on had to
 * do it again. The flag is an administrator decision on staging as it is on
 * prod: `insertFlagDefaults` seeds it off on a fresh database, and after that
 * only the console moves it.
 */

import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';

import { StagingSeedRegistry } from '../../infra/staging-seed/staging-seed.registry.js';
import type {
  StagingSeedContributor,
  StagingSeedOutcome,
} from '../../infra/staging-seed/staging-seed.types.js';
import { FlagsService } from './flags.service.js';

/** PDD §19 step 1's three "off" flags. */
const PHASE_ONE_OFF = ['date_events', 'rps_challenge', 'gift_this'] as const;

@Injectable()
export class FlagsStagingSeedContributor implements OnModuleInit, StagingSeedContributor {
  private readonly logger = new Logger(FlagsStagingSeedContributor.name);

  readonly name = 'flags';
  readonly order = 40;

  constructor(
    private readonly registry: StagingSeedRegistry,
    private readonly flags: FlagsService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async seed(): Promise<StagingSeedOutcome> {
    for (const key of PHASE_ONE_OFF) {
      // `targeting: {}` as well as `disabled`: a leftover targeting rule on a
      // disabled flag is invisible until somebody enables it, and then decides
      // who sees the feature for reasons nobody remembers setting.
      await this.flags.set(key, { state: 'disabled', rolloutPct: 0, targeting: {} }, null);
    }

    this.logger.log(`staging seed: ${String(PHASE_ONE_OFF.length)} flag(s) forced off`);
    return { written: { feature_flags: PHASE_ONE_OFF.length } };
  }
}
