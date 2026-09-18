/**
 * The `match` conversation kind's rules, answered to `modules/social`
 * (P67 · `DATE-4`; feature map §15 "chat unlock"; ADR-075 §3).
 *
 * Registers into `ConversationRulesRegistry` for kind `match` in its own
 * `onModuleInit`. `maySend` is the contracts' `matchChatDecision` over the
 * conversation's row — lock-free, one read — with `chatsWritable` from
 * `dating.mode_off_effects` resolved at the sender's region only when the
 * match is paused (the one case the row matters). A conversation with no
 * match behind it, or a sender who is not a party, is refused with no
 * reason: the registry already treats a throw the same way.
 *
 * `afterSent` records the first move synchronously; `MatchFirstMoveListener`
 * is the at-least-once backstop.
 */

import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { matchChatDecision } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  DATING_PROFILES,
  type DatingProfiles,
} from '../../profile/directory/dating-profiles.port.js';
import {
  ConversationRulesRegistry,
  type GatedConversation,
  type SendDecision,
} from '../../social/messaging/conversation-rules.registry.js';
import { toRelation } from './match-projection.js';
import { isParty, MatchService } from './match.service.js';
import { MatchStore } from './match.store.js';

@Injectable()
export class MatchChatGate implements OnModuleInit {
  private readonly logger = new Logger(MatchChatGate.name);

  constructor(
    private readonly registry: ConversationRulesRegistry,
    private readonly store: MatchStore,
    private readonly matches: MatchService,
    private readonly config: ConfigStore,
    @Inject(DATING_PROFILES) private readonly profiles: DatingProfiles,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      kind: 'match',
      maySend: (conversation, senderId, now) => this.maySend(conversation, senderId, now),
      afterSent: (conversation, senderId, sentAt) =>
        this.matches.recordFirstMove(conversation.id, senderId, sentAt).then(() => undefined),
    });
  }

  async maySend(
    conversation: GatedConversation,
    senderId: string,
    now: Date,
  ): Promise<SendDecision> {
    const row =
      (await this.store.findByConversation(conversation.id)) ??
      (conversation.subjectId === null ? null : await this.store.find(conversation.subjectId));
    if (row === null || !isParty(row, senderId)) {
      this.logger.warn(
        `conversation ${conversation.id} is a match chat with no match for ${senderId}; refusing`,
      );
      return { allowed: false, reason: null };
    }

    const chatsWritable =
      row.pausedAt === null
        ? false
        : (await this.snoozePause(row.userA, row.userB)) || (await this.chatsWritableFor(senderId));
    const decision = matchChatDecision(toRelation(row), senderId, now, { chatsWritable });
    return decision.allowed ? { allowed: true } : { allowed: false, reason: decision.reason };
  }

  /**
   * P71 · `DATE-7`: a paused match whose two people are both in Date Mode is
   * paused by a snooze, and Snooze keeps chats (feature map §15) — whatever
   * `chatsWritable` says about Date Mode off.
   */
  private async snoozePause(userA: string, userB: string): Promise<boolean> {
    const facts = await this.profiles.matchFactsOf([userA, userB]);
    return facts.get(userA)?.datingEnabled === true && facts.get(userB)?.datingEnabled === true;
  }

  /** `dating.mode_off_effects.chatsWritable` at the sender's region — a brand-scoped row. */
  private async chatsWritableFor(senderId: string): Promise<boolean> {
    const facts = (await this.profiles.matchFactsOf([senderId])).get(senderId);
    const effects = await this.config.get(
      'dating.mode_off_effects',
      facts?.country === null || facts?.country === undefined ? {} : { region: facts.country },
    );
    return effects.chatsWritable;
  }
}
