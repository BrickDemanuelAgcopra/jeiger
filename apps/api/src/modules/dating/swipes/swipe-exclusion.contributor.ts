/**
 * The `'swipes'` half of PDD §10's "not blocked/passed/matched"
 * (P66 · `DATE-1`; ADR-073 §4, ADR-074 §5).
 *
 * Every person the viewer holds a live swipe on — a pass **or a like**. PDD
 * §10 lists only "passed", but a like that has not matched yet has no second
 * action available on the card, and showing it again would either spend a
 * second like or make the first one look lost; the person returns to the feed
 * only when a backtrack undoes a pass (PRD §12 q373). Matched pairs are P67's
 * contributor, which needs no row here because a match is built from two live
 * likes that are both already excluded.
 *
 * A failing read throws, and the registry lets it out: the engine refuses the
 * page rather than show somebody a person they passed on.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { CandidateExclusionRegistry } from '../candidates/candidate-exclusion.registry.js';
import { SwipeStore } from './swipe.store.js';

@Injectable()
export class SwipeExclusionContributor implements OnModuleInit {
  constructor(
    private readonly registry: CandidateExclusionRegistry,
    private readonly store: SwipeStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'swipes',
      excludedIdsFor: (viewerId) => this.store.liveTargetsOf(viewerId),
    });
  }
}
