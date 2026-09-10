/**
 * `SUPPORT_CONVERSATIONS` — feature map §38's "match & conversation viewer
 * (restricted)".
 *
 * The one panel of the support console that is not a `SupportSectionContributor`,
 * and the reason is in the word *restricted*. Every other panel answers "what is
 * true about this account"; this one answers "show me what two people said to
 * each other", which is:
 *
 *  - **per thread**, not per account, so it cannot be a section that loads with
 *    the page — an agent opens one conversation because they have a reason to;
 *  - **audited per read**, because "who looked at this thread and when" is the
 *    question somebody will ask, and a panel that loaded with the dossier would
 *    produce an audit row every time a page rendered;
 *  - **behind `permission.user.impersonate`**, because reading somebody's
 *    correspondence is the same class of act as looking through their eyes and
 *    should need the same permission — which §38 gives to Customer Support and
 *    to nobody else outside the Super Admin.
 *
 * A port rather than a service import: `modules/social` owns `conversations`
 * and `messages`, `modules/trust` may not read either, and the console needs
 * one method. `modules/social` binds this token in P25.
 */

export const SUPPORT_CONVERSATIONS = Symbol('SUPPORT_CONVERSATIONS');

/** One message, as a support agent sees it. */
export interface SupportMessageView {
  readonly id: string;
  readonly senderId: string | null;
  readonly body: string;
  readonly sentAt: string;
  /** True when the message was deleted or redacted; `body` is then empty. */
  readonly removed: boolean;
}

export interface SupportConversationView {
  readonly conversationId: string;
  readonly kind: string;
  readonly participantIds: readonly string[];
  readonly messages: readonly SupportMessageView[];
}

export interface SupportConversationsPort {
  /** The threads this account is in — metadata only, no bodies. */
  listFor(userId: string, limit: number): Promise<readonly SupportConversationView[]>;

  /**
   * One thread, with its messages.
   *
   * @returns `null` when there is no such conversation, which the console turns
   * into a 404 — the same answer for "no such thread" and "a thread this
   * deployment does not hold".
   */
  thread(conversationId: string, limit: number): Promise<SupportConversationView | null>;
}
