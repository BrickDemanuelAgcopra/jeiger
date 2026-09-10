/**
 * Claims the `conversation` media owner type (`SOC-1`, `INB-1`; feature map
 * §19 row 4, §24).
 *
 * Attachments hang off the **conversation**, not the message, and that is the
 * whole of the design: a client uploads before it sends, so at upload time the
 * message does not exist and cannot be the owner id. The conversation does.
 *
 * It also makes both of this registry's questions the same one lookup:
 *
 *  - `canManage` — may this principal attach a file here? Yes if they are a
 *    participant who has not left. Somebody who left a group keeps their old
 *    messages in it and may not add new files to it.
 *  - `isVisible` — may this viewer see the gallery? The same answer. A
 *    conversation's attachments are as private as the conversation, and a
 *    logged-out viewer is never a participant.
 *
 * `MediaOwnerRegistry` turns a throw into a denial, which is the posture this
 * wants: a database blip should refuse an upload, not open one.
 *
 * Note what this does **not** do: it does not check whether the *message* the
 * attachment ends up on is legitimate. That is `MessageService.assertShape`,
 * which requires every attachment id to be one this conversation already owns —
 * so the two halves together are what stops a client attaching somebody else's
 * photo by id.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { MediaOwnerRegistry } from '../../content/media/owners/media-owner.registry.js';
import { ConversationStore } from './conversation.store.js';

@Injectable()
export class ConversationMediaOwnerContributor implements OnModuleInit {
  constructor(
    private readonly registry: MediaOwnerRegistry,
    private readonly conversations: ConversationStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      ownerType: 'conversation',
      canManage: async (principal, ownerId) => this.isActiveParticipant(principal.id, ownerId),
      isVisible: async (principal, ownerId) =>
        principal === null ? false : this.isActiveParticipant(principal.id, ownerId),
    });
  }

  private async isActiveParticipant(userId: string, conversationId: string): Promise<boolean> {
    const participant = await this.conversations.participantOf(conversationId, userId);
    return participant !== null && participant.leftAt === null;
  }
}
