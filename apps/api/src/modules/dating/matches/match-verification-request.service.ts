/**
 * "Ask match to verify" — feature map §30 row 1 (P70 · `VER-1`; ADR-078).
 *
 * Either seat of an **active** match may ask the other to verify their photos,
 * **once per match** (`match_verification_requests`' primary key), and only
 * while the other has no verification badge — asking a verified person is a
 * request nothing can satisfy. The asked person gets
 * `dating.verification_request` (push and inbox), naming the asker by display
 * name and deep-linking to their own verification screen; nothing about the
 * match or the asker's profile travels with it.
 *
 * Whether the asked person *can* verify where they are is their own
 * `/me/verification` answer (the `photo_verification` flag at their country):
 * the asker's request is not refused for it, because the asker's country is
 * not the one that decides (PRD §12 q415).
 *
 * P71 · `SOC-2`: the request is also a `verification_request` line in the
 * match chat, attributed to the asker (`MATCH_CHATS.postVerificationRequest`),
 * written after the row so it appears once. Best-effort, like the notice: the
 * request stands without it, and it is not a move on the first-move timer.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { NotificationsService } from '../../notification/notifications.service.js';
import { MATCH_CHATS, type MatchChatsPort } from '../../social/messaging/match-chats.port.js';
import {
  DATING_PROFILES,
  type DatingProfiles,
} from '../../profile/directory/dating-profiles.port.js';
import { DatingRejectedError } from '../dating-errors.js';
import { isParty } from './match.service.js';
import { MatchStore } from './match.store.js';

export interface VerificationRequestOutcome {
  /** `sent` the first time; `already_sent` when this dater asked on this match before. */
  readonly status: 'sent' | 'already_sent';
}

@Injectable()
export class MatchVerificationRequestService {
  private readonly logger = new Logger(MatchVerificationRequestService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly matches: MatchStore,
    private readonly notifications: NotificationsService,
    @Inject(DATING_PROFILES) private readonly profiles: DatingProfiles,
    @Inject(MATCH_CHATS) private readonly chats: MatchChatsPort,
  ) {}

  async ask(requesterId: string, matchId: string): Promise<VerificationRequestOutcome> {
    const match = await this.matches.find(matchId);
    if (match === null || !isParty(match, requesterId)) {
      throw new DatingRejectedError('not_found', 'No such match of yours.');
    }
    if (match.status !== 'active') {
      throw new DatingRejectedError('conflict', 'That match is no longer active.', {
        reason: 'match_inactive',
      });
    }
    const targetId = match.userA === requesterId ? match.userB : match.userA;

    const facts = await this.profiles.candidateFactsOf([requesterId, targetId]);
    if (facts.get(targetId)?.verified === true) {
      throw new DatingRejectedError('conflict', 'Your match is already verified.', {
        reason: 'already_verified',
      });
    }

    const inserted: { match_id: string }[] = await this.dataSource.query(
      `INSERT INTO match_verification_requests (match_id, requester_id, target_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (match_id, requester_id) DO NOTHING
       RETURNING match_id`,
      [matchId, requesterId, targetId],
    );
    if (inserted.length === 0) return { status: 'already_sent' };

    try {
      await this.chats.postVerificationRequest(matchId, requesterId);
    } catch (error) {
      this.logger.warn(
        `could not write the verification request into match ${matchId}'s chat: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    try {
      await this.notifications.trigger({
        templateKey: 'dating.verification_request',
        recipients: [{ userId: targetId }],
        variables: { requesterName: facts.get(requesterId)?.displayName ?? 'Your match' },
        idempotencyKey: `verification-request:${matchId}:${requesterId}`,
      });
    } catch (error) {
      // The request stands; a lost notice is the recoverable half.
      this.logger.error(
        `could not notify the verification request on match ${matchId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    return { status: 'sent' };
  }
}
