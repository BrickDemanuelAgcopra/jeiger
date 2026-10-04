/**
 * `modules/flags` — feature flags, rollout and targeting (`FLAG-1`).
 *
 * `@Global()` for the same reason `ConfigModule` is: `FlagsService.isOn` is step
 * 1 of the PDD §6 pipeline, so every module from P14 onward reaches it
 * indirectly through `can()` and several reach it directly. Making each of them
 * import this module would be twenty-seven identical import lines expressing
 * nothing — the flag check is infrastructure to them, like the `DataSource`.
 *
 * It exports the *service*, not the repository. A module that could read
 * `targeting_json` would eventually branch on a country or a plan inside it,
 * which is precisely what CLAUDE.md's absolute prohibitions forbid; the exported
 * surface is three read methods that answer yes or no (`FlagsReader`).
 *
 * `ConfigModule` provides `AuditService`, which this module writes to on every
 * admin mutation. That works without an import here because `ConfigModule` is
 * itself `@Global()` — the same arrangement, one layer down.
 */

import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AdminFlagsController } from './admin-flags.controller.js';
import { IsFlagKeyConstraint, IsFlagTargetingConstraint } from './dto/flags.dto.js';
import { EarlyAccessRegistry } from './early-access.registry.js';
import { FeatureFlag } from './entities/feature-flag.entity.js';
import { FlagsController } from './flags.controller.js';
import { FlagsService } from './flags.service.js';
import { FlagsStagingSeedContributor } from './staging-seed.contributor.js';
import { AdminExperimentsController } from './experiments/admin-experiments.controller.js';
import { ExperimentConversionsConsumer } from './experiments/experiment-conversions.consumer.js';
import { ExperimentsController } from './experiments/experiments.controller.js';
import { FlagCohortsDataRightsContributor } from './flag-cohorts-data-rights.contributor.js';
import { ExperimentsDataRightsContributor } from './experiments/experiments-data-rights.contributor.js';
import { ExperimentsService } from './experiments/experiments.service.js';
import { ExperimentsStore } from './experiments/experiments.store.js';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([FeatureFlag])],
  controllers: [
    FlagsController,
    AdminFlagsController,
    // TASK-105a · experiments run inside a flag's audience (ADR-160).
    ExperimentsController,
    AdminExperimentsController,
  ],
  providers: [
    FlagsService,
    // TASK-092g · filled by the entitlement module; see its header.
    EarlyAccessRegistry,
    // Registered as providers so `class-validator`'s container can resolve them,
    // as in `ConfigModule`.
    IsFlagKeyConstraint,
    IsFlagTargetingConstraint,
    // PDD §19 step 1's flag states, as a `StagingSeedRegistry` contributor
    // (P41 · TASK-041a).
    FlagsStagingSeedContributor,
    ExperimentsStore,
    ExperimentsService,
    ExperimentConversionsConsumer,
    ExperimentsDataRightsContributor,
    // P105b · an erased account leaves every `targeting.cohort` (Bee's invite list).
    FlagCohortsDataRightsContributor,
  ],
  // `ExperimentsService` for TASK-105b's Bee, as `ExperimentsReader`.
  exports: [FlagsService, EarlyAccessRegistry, ExperimentsService],
})
export class FlagsModule {}
