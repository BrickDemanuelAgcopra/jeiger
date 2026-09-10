/**
 * Claims the `isBlocked` half of `ViewerRelationRegistry` (`SOC-1`, `PROF-5`).
 *
 * P18 built that seam and wrote its own header explaining why: *"a preview
 * endpoint that ignores blocks is a privacy hole, and the alternative to a seam
 * is P24 reworking every read in [the profile] module. Until something registers
 * it, nobody is blocked — which is true today, there being no blocks."*
 *
 * This is the registration that makes it stop being true. From here on, every
 * profile read goes through a block check in **both** directions, and a blocked
 * viewer gets the same 404 as an id that was never real.
 *
 * `isMatch` is deliberately not implemented. The contributor interface makes
 * both methods optional precisely so P24 and P65 can each answer their own
 * half — `matches` is P65's table and this module knows nothing about it.
 *
 * The registry treats a contributor that **throws** as "blocked", which is the
 * failure direction it documents: showing a profile to somebody who blocked its
 * owner cannot be taken back, while refusing one for the length of an outage is
 * a page that loads later.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { ViewerRelationRegistry } from '../../profile/privacy/viewer-relation.registry.js';
import { BlockStore } from './block.store.js';

@Injectable()
export class SocialViewerRelationContributor implements OnModuleInit {
  constructor(
    private readonly registry: ViewerRelationRegistry,
    private readonly blocks: BlockStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'social',
      isBlocked: async (viewerId, ownerId) => this.blocks.existsBetween(viewerId, ownerId),
    });
  }
}
