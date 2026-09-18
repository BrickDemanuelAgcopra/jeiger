/**
 * `MATCH_CHATS` — the conversation about one match (`DATE-4`, `SOC-1`;
 * feature map §15 "Match, chat"; P67 · TASK-067; ADR-075 §3).
 *
 * `CONVERSATION_KINDS` has carried `match` since P24 with the note "P67's
 * dating chat … catalogued, not creatable", because a chat created over HTTP
 * would have none of the match's rules attached to it. This port is where the
 * rules attach — the `EVENT_CHATS` split: `modules/dating` decides **that
 * there is a match and who is in it**, and this module only stores the
 * thread. What may be *written* into it is the owner's decision too, asked on
 * every send through `ConversationRulesRegistry`.
 *
 * - **One chat per match**, keyed on `(subject_type 'match', subject_id)` —
 *   `conversations_subject_key` makes a concurrent open one thread.
 * - **Both people are `member`s**; nobody holds `owner`, so the participant
 *   routes cannot add a third person or remove one — the membership is the
 *   match's and changes only through this port.
 * - **`hide` is a leave for both** (`left_at`, timelines removed): an
 *   unmatched chat disappears from both inboxes and the messages stay until
 *   retention, the `leave` semantics `SOC-1` already has. `reopen` is a
 *   rejoin for both — a rematch.
 * - Messages go through `/conversations/:id/messages` like any other thread,
 *   with its restrictions, blocks, rate limits and moderation — plus the
 *   match's own gate.
 */

export interface MatchChatsPort {
  /**
   * Open the match's chat with both people in it, or return the existing one.
   * Idempotent; a person who left is put back.
   */
  open(input: {
    readonly matchId: string;
    readonly userIds: readonly [string, string];
  }): Promise<{ readonly conversationId: string; readonly created: boolean }>;

  /** Put both people back into the match's chat (a rematch). No chat is not an error. */
  reopen(matchId: string): Promise<void>;

  /** Take both people out of the match's chat (an unmatch). No chat is not an error. */
  hide(matchId: string): Promise<void>;

  /**
   * P71 · `SOC-2`: write the `verification_request` line into the match's
   * chat, attributed to the asker. The dating module has already decided the
   * request (once per match and asker) and sends its own notification; the
   * line is not a move and passes no first-move gate. `null` when the match
   * has no chat yet. Throws when a block now stands between the two.
   */
  postVerificationRequest(
    matchId: string,
    requesterId: string,
  ): Promise<{ readonly messageId: string } | null>;
}

export const MATCH_CHATS = Symbol.for('jeiger:social:match-chats');
