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
 *
 * TASK-244c: money moves through commerce's `@Global()` ports
 * (`TOURNAMENT_ENTRY_BILLING`, `LEDGER`, `STRIPE_GATEWAY`, `PAYOUT_ACCOUNTS`)
 * and the fee through `FEE_ENGINE`; the payment outcome arrives as a domain
 * event (`TournamentPaymentListener`). `TournamentPaymentService` is exported
 * for `TournamentJobsModule`, which only `api-worker` imports.
 *
 * TASK-244h: `TournamentFeeBillService` bills organizers for the platform fees
 * of offline entries through the same port's off-session half; exported for
 * the same sweep.
 *
 * TASK-244d: `TournamentMatchService` scores, rules, corrects, advances and
 * schedules matches (`TournamentMatchesController`, the standings read on
 * `TournamentPublicController`); exported for the worker's auto-confirm job and
 * sweep (`TournamentJobsModule`).
 *
 * TASK-248: Swiss rounds (`TournamentSwissService`), offline score replay
 * (`TournamentOfflineScoreService`) and season circuits
 * (`TournamentCircuitService`, which reads a venue league through the
 * restaurant module's `@Global()` `VENUE_LEAGUE_FACTS` port, optionally).
 *
 * TASK-248a: rotating-partner rounds (`TournamentRotatingService`): games of four
 * stored as matches whose partners are `tournament_match_partners` rows (q1420).
 *
 * TASK-247b: golf match-play cards (`TournamentGolfMatchService`, through the
 * match service's write lock) and a round's tee sheet held at the course
 * (`TournamentVenueHoldService`, through the restaurant module's `@Global()`
 * `VENUE_TOURNAMENT_HOLDS` port, optionally — absent, the act is refused).
 *
 * TASK-248d: a tournament's results as DUPR's and USATT's import files
 * (`TournamentExportService`) and the JEIGER rating (`TournamentRatingService`):
 * the match service announces `tournament.match.final`, `TournamentRatingListener`
 * enqueues one record job per match, and the worker rates each ended period —
 * exported for `TournamentJobsModule`. Blocks come through social's `@Global()`
 * `SOCIAL_GRAPH`.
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
import { TournamentFeeBillStore } from './tournament-fee-bill.store.js';
import { TournamentFeeBillService } from './tournament-fee-bill.service.js';
import {
  TournamentBrowseController,
  TournamentRulesetsPublicController,
} from './tournament-browse.controller.js';
import { TournamentGate } from './tournament-gate.service.js';
import { TournamentMatchService } from './tournament-match.service.js';
import { TournamentMatchStore } from './tournament-match.store.js';
import {
  TournamentCourtGroupsController,
  TournamentMatchesController,
} from './tournament-matches.controller.js';
import { TournamentNotifier } from './tournament-notifier.service.js';
import { TournamentOrganizerService } from './tournament-organizer.service.js';
import { TournamentPaymentListener } from './tournament-payment.listener.js';
import { TournamentPaymentService } from './tournament-payment.service.js';
import { TournamentPaymentsController } from './tournament-payments.controller.js';
import { TournamentPublicController } from './tournament-public.controller.js';
import { TournamentReadService } from './tournament-read.service.js';
import { TournamentRegistrationService } from './tournament-registration.service.js';
import { TournamentRosterService } from './tournament-roster.service.js';
import { TournamentRulesetService } from './tournament-ruleset.service.js';
import { TournamentScorecardService } from './tournament-scorecard.service.js';
import { TournamentScorecardStore } from './tournament-scorecard.store.js';
import {
  TournamentLeaderboardPublicController,
  TournamentScorecardsController,
} from './tournament-scorecards.controller.js';
import { TournamentsController } from './tournaments.controller.js';
import { TournamentGolfMatchController } from './tournament-golf-match.controller.js';
import { TournamentGolfMatchService } from './tournament-golf-match.service.js';
import { TournamentGolfMatchStore } from './tournament-golf-match.store.js';
import { TournamentVenueHoldService } from './tournament-venue-hold.service.js';
import {
  MeTournamentCircuitsController,
  TournamentCircuitsController,
  TournamentCircuitsPublicController,
} from './tournament-circuits.controller.js';
import { TournamentCircuitService } from './tournament-circuit.service.js';
import { TournamentCircuitStore } from './tournament-circuit.store.js';
import { TournamentOfflineScoresController } from './tournament-offline.controller.js';
import { TournamentOfflineScoreService } from './tournament-offline.service.js';
import { TournamentOfflineStore } from './tournament-offline.store.js';
import {
  TournamentSwissController,
  TournamentSwissPublicController,
} from './tournament-swiss.controller.js';
import { TournamentSwissService } from './tournament-swiss.service.js';
import {
  TournamentRotatingController,
  TournamentRotatingPublicController,
} from './tournament-rotating.controller.js';
import { TournamentRotatingService } from './tournament-rotating.service.js';
import { TournamentTieController } from './tournament-tie.controller.js';
import { TournamentTieService } from './tournament-tie.service.js';
import { TournamentTieStore } from './tournament-tie.store.js';
import {
  MeTournamentRatingsController,
  TournamentExportsController,
  TournamentRatingsController,
} from './tournament-ratings.controller.js';
import { TournamentExportService } from './tournament-export.service.js';
import { TournamentRatingListener } from './tournament-rating.listener.js';
import { TournamentGameRatingRecorder } from './tournament-game-rating.recorder.js';
import { TournamentRatingService } from './tournament-rating.service.js';
import { TournamentRatingStore } from './tournament-rating.store.js';

@Module({
  controllers: [
    // TASK-244i: `GET /tournaments` beside the organizer's `/tournaments` writes (no GET there).
    TournamentBrowseController,
    TournamentRulesetsPublicController,
    TournamentsController,
    TournamentEntriesController,
    TournamentPaymentsController,
    TournamentPublicController,
    // TASK-244d: scoring, rulings and courts (`/tournaments/:id/matches…`).
    TournamentMatchesController,
    // TASK-246 (q1384): `/tournaments/:id/court-groups`, the shared floors the scheduler reads.
    TournamentCourtGroupsController,
    // TASK-247: golf and bowling — courses, start lists, cards, the stepladder, leaderboards.
    TournamentScorecardsController,
    TournamentLeaderboardPublicController,
    // TASK-247b: golf match-play cards and a round's tee sheet held at the course.
    TournamentGolfMatchController,
    // TASK-248: Swiss rounds, offline score replay and season circuits.
    TournamentSwissController,
    TournamentSwissPublicController,
    TournamentOfflineScoresController,
    TournamentCircuitsController,
    TournamentCircuitsPublicController,
    MeTournamentCircuitsController,
    // TASK-248a: rotating-partner rounds and their table.
    TournamentRotatingController,
    TournamentRotatingPublicController,
    // TASK-245b: table tennis team ties, rubber by rubber.
    TournamentTieController,
    // TASK-248d: DUPR / USATT files and the JEIGER rating.
    TournamentExportsController,
    MeTournamentRatingsController,
    TournamentRatingsController,
    MeTournamentsController,
    AdminTournamentRulesetsController,
    AdminTournamentsController,
  ],
  providers: [
    TournamentStore,
    TournamentMatchStore,
    TournamentGate,
    TournamentNotifier,
    TournamentAdmissionService,
    TournamentPaymentService,
    TournamentPaymentListener,
    TournamentFeeBillStore,
    TournamentFeeBillService,
    TournamentRulesetService,
    TournamentOrganizerService,
    TournamentRegistrationService,
    // TASK-246 (q1383): team rosters.
    TournamentRosterService,
    TournamentReadService,
    TournamentMatchService,
    // TASK-247: aggregate divisions (golf, bowling).
    TournamentScorecardStore,
    TournamentScorecardService,
    // TASK-247b (q1408-q1413): golf match play, and the restaurant's tee-sheet port (optional).
    TournamentGolfMatchStore,
    TournamentGolfMatchService,
    TournamentVenueHoldService,
    // TASK-248 (q1396-q1402): Swiss pairing, offline replay and circuits.
    TournamentSwissService,
    TournamentOfflineStore,
    TournamentOfflineScoreService,
    TournamentCircuitStore,
    TournamentCircuitService,
    // TASK-248a (q1420): rotating-partner divisions.
    TournamentRotatingService,
    // TASK-245b (q1440-q1443): table tennis team ties.
    TournamentTieStore,
    TournamentTieService,
    // TASK-248d (q1450-q1453): rating-body files and the JEIGER rating.
    TournamentExportService,
    TournamentRatingStore,
    TournamentRatingService,
    TournamentRatingListener,
    // TASK-262b: a competitive friendly game's confirmed result, into the rating.
    TournamentGameRatingRecorder,
    TournamentDataRightsContributor,
  ],
  exports: [
    TournamentPaymentService,
    TournamentFeeBillService,
    TournamentMatchService,
    TournamentRatingService,
  ],
})
export class TournamentModule {}
