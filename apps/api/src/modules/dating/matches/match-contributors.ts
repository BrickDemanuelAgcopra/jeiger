/**
 * The three seams P65 and P61 left for "the match", bound (P67 · `DATE-4`).
 *
 * - `CandidateExclusionRegistry` (`'matches'`): everyone the viewer has a
 *   match row with, whatever its status — a matched, expired or unmatched
 *   person never returns to the feed (PRD §12 q382). A throw fails the page,
 *   the registry's own policy.
 * - `ViewerRelationRegistry.isMatch` (`modules/profile`): `PROF-5`'s
 *   `matches` visibility and `dmControl: matches`. **Active** matches only —
 *   an expired match is not a relation somebody chose to keep showing their
 *   answers to.
 * - `DateEventMatchRegistry.isMatch` (`modules/event`): `date_event.require_match`,
 *   the safety default P61 shipped closed until this registration (PRD §12
 *   q346). Active only, for the same reason. P69 adds `activeCounterpartOf`,
 *   which *Suggest a Date* resolves a draft's invitee through.
 *
 * Each registers in its own `onModuleInit` and is injected by nothing.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DateEventMatchRegistry } from '../../event/participants/date-event-match.registry.js';
import { ViewerRelationRegistry } from '../../profile/privacy/viewer-relation.registry.js';
import { CandidateExclusionRegistry } from '../candidates/candidate-exclusion.registry.js';
import { MatchStore } from './match.store.js';

@Injectable()
export class MatchExclusionContributor implements OnModuleInit {
  constructor(
    private readonly registry: CandidateExclusionRegistry,
    private readonly store: MatchStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'matches',
      excludedIdsFor: (viewerId) => this.store.counterpartsOf(viewerId),
    });
  }
}

@Injectable()
export class MatchRelationContributor implements OnModuleInit {
  constructor(
    private readonly relations: ViewerRelationRegistry,
    private readonly dateEvents: DateEventMatchRegistry,
    private readonly store: MatchStore,
  ) {}

  onModuleInit(): void {
    this.relations.register({
      name: 'dating',
      isMatch: (viewerId, ownerId) => this.store.isActiveMatch(viewerId, ownerId),
    });
    this.dateEvents.register({
      name: 'dating',
      isMatch: (organizerUserId, inviteeUserId) =>
        this.store.isActiveMatch(organizerUserId, inviteeUserId),
      // P69 · Suggest a Date: the other seat of an active match the caller holds.
      activeCounterpartOf: (userId, matchId) => this.store.activeCounterpartOf(userId, matchId),
    });
  }
}
