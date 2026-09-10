/**
 * "May this person open a conversation with that one?" — the half of the
 * question `modules/social` cannot answer.
 *
 * `PROF-5`'s `dmControl` (`anyone | matches | friends | none`) is stored in
 * `profiles.privacy_json`, and `packages/contracts/src/profile.ts` says why it
 * lives there and is *enforced* elsewhere: "storing it beside the rest of the
 * profile's privacy is what lets one screen show all of it; enforcing it here
 * would mean this module knowing what a conversation is".
 *
 * Enforcing it in `modules/social` alone is not possible either, and the reason
 * is worth stating: of the four settings, `social` can answer `friends` and
 * nothing else. `anyone` and `none` need the stored value; `matches` needs
 * P65's `matches` table, which this module already reaches through
 * `ViewerRelationRegistry`. So the split is the only one that works — `social`
 * supplies the one fact it owns and asks for a decision.
 *
 * A token rather than the class, so a unit test in `modules/social` supplies
 * one method instead of a store, a registry and a repository.
 */

export interface DmDecisionContext {
  /** Whether the two accounts are accepted friends. `modules/social`'s answer. */
  readonly isFriend: boolean;
}

export interface MessagingPolicy {
  /**
   * May `senderId` open or continue a direct conversation with `ownerId`?
   *
   * **Fails closed.** A profile that cannot be read resolves to `false`, for the
   * reason every privacy decision in this codebase does: refusing a message for
   * the length of an outage is a message sent later, and delivering one the
   * recipient's setting forbids cannot be taken back.
   */
  canReceiveDirectMessage(
    ownerId: string,
    senderId: string,
    context: DmDecisionContext,
  ): Promise<boolean>;
}

export const MESSAGING_POLICY = Symbol('MESSAGING_POLICY');
