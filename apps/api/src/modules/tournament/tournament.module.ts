/**
 * `modules/tournament` — tournaments for premium organizers (`TRN-*`; TASK-244b,
 * PDD §4 and §8.14, ADR-182).
 *
 * Reads and writes its own tables only (`tournament_*`, `tournaments`); a name
 * comes through `PROFILE_NAMES`, a capability through `EntitlementResolver`, a
 * switch through `FlagsService`, a rule through `ConfigStore` and an admin audit
 * row through `AuditService` — all `@Global()`, so this imports nothing.
 *
 * In `api-core` for its routes and in `api-worker` for its erasure contributor
 * (`TournamentDataRightsContributor`): a module absent from the worker's root is
 * one whose rows survive an erasure.
 */

import { Module } from '@nestjs/common';

import {
  AdminTournamentRulesetsController,
  AdminTournamentsController,
} from './admin-tournaments.controller.js';
import { MeTournamentsController } from './me-tournaments.controller.js';
import { TournamentStore } from './tournament.store.js';
import { TournamentAdmissionService } from './tournament-admission.service.js';
import { TournamentDataRightsContributor } from './tournament-data-rights.contributor.js';
import { TournamentEntriesController } from './tournament-entries.controller.js';
import { TournamentGate } from './tournament-gate.service.js';
import { TournamentOrganizerService } from './tournament-organizer.service.js';
import { TournamentPublicController } from './tournament-public.controller.js';
import { TournamentReadService } from './tournament-read.service.js';
import { TournamentRegistrationService } from './tournament-registration.service.js';
import { TournamentRulesetService } from './tournament-ruleset.service.js';
import { TournamentsController } from './tournaments.controller.js';

@Module({
  controllers: [
    TournamentsController,
    TournamentEntriesController,
    TournamentPublicController,
    MeTournamentsController,
    AdminTournamentRulesetsController,
    AdminTournamentsController,
  ],
  providers: [
    TournamentStore,
    TournamentGate,
    TournamentAdmissionService,
    TournamentRulesetService,
    TournamentOrganizerService,
    TournamentRegistrationService,
    TournamentReadService,
    TournamentDataRightsContributor,
  ],
})
export class TournamentModule {}
