/**
 * Accepted friends for the event invitee picker (TASK-170 · `EVT-11`; PRD §12
 * q1266). Registered into the event module's `InviteeSourceRegistry`, injected
 * by nothing.
 *
 * Through `FriendService.list`, so the `friends_enabled` flag still decides:
 * with friends switched off this source answers nobody rather than throwing,
 * because "no friends here" is an answer, not an outage.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { InviteeSourceRegistry } from '../../event/invitees/invitee-source.registry.js';
import { FriendRejectedError, FriendService } from './friend.service.js';

@Injectable()
export class FriendInviteeSource implements OnModuleInit {
  constructor(
    private readonly registry: InviteeSourceRegistry,
    private readonly friends: FriendService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'social.friends',
      source: 'friends',
      suggest: async (query) => {
        try {
          const page = await this.friends.list(
            query.userId,
            'accepted',
            { limit: query.limit, offset: 0 },
            { flags: query.flags, config: {} },
          );
          return page.items.map((friend) => friend.userId);
        } catch (error) {
          if (error instanceof FriendRejectedError && error.reason === 'disabled') return [];
          throw error;
        }
      },
    });
  }
}
