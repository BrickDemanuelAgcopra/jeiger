/**
 * `BUSINESS_THREADS` — how another module routes a request into a business
 * inbox (`INB-1`, feature map §24: "venue and theme-product requests route
 * here"; P44).
 *
 * `modules/social` owns `conversations`, `conversation_participants` and the
 * Cassandra `messages`, and nothing else may write them. A venue request is
 * nonetheless a thread in that inbox, so the owner answers two narrow
 * questions and no more:
 *
 * - **open the thread about this subject**, once — keyed on `(subjectType,
 *   subjectId)`, which `conversations_subject_key` makes unique, so a
 *   redelivered trigger gets the thread it already opened;
 * - **write a system line into it** — "the venue accepted", in order beside the
 *   conversation;
 * - **set its AI summary** (P84b) — one line at the head of a lead thread,
 *   written by `modules/services` because composing it needs a project this
 *   module has never heard of, and stored here because
 *   `conversations.ai_summary` is this module's column. Neither half can do
 *   the other's, which is the shape a write port exists for (P45's
 *   `EVENT_NEGOTIATION`).
 *
 * Who is on the business side is *not* the caller's to say: it is everyone
 * holding `permission.inbox.manage` at the business's scope, resolved by
 * `BusinessInboxService` exactly as for a customer's own message. That is why
 * a Manager sees a venue request and a Billing Only account does not.
 *
 * Sending a *person's* message stays an HTTP call: the organizer and the venue
 * reply through `/conversations/:id` like anybody else.
 */

export interface OpenSystemThreadInput {
  readonly businessId: string;
  /** The account on the customer side — the organizer. */
  readonly customerId: string;
  /** `BUSINESS_THREAD_SUBJECT_TYPES`; at most 32 characters. */
  readonly subjectType: string;
  readonly subjectId: string;
  readonly title: string;
  /** The first line, written as a `system` message. */
  readonly body: string;
}

export interface OpenedThread {
  readonly conversationId: string;
  /** False when the thread already existed and nothing was written. */
  readonly created: boolean;
}

export interface BusinessThreadsPort {
  openSystemThread(input: OpenSystemThreadInput): Promise<OpenedThread>;
  postSystemLine(conversationId: string, body: string): Promise<void>;
  /**
   * The accounts that work this business's inbox right now — the recipients of
   * the notification that tells them a request arrived. The same set a new
   * thread's business side is built from, so nobody is told about a thread
   * they cannot open.
   */
  businessTeam(businessId: string): Promise<readonly string[]>;
  /**
   * `INB-1`'s AI lead summary, on the thread it is about.
   *
   * Replaces whatever is there; `null` removes it. The **caller** decides
   * whether there should be one at all — the flag, the kill switch and
   * whether a model answered usably are all questions this module cannot ask,
   * and it does not re-ask them.
   */
  setAiSummary(conversationId: string, summary: string | null): Promise<void>;
}

export const BUSINESS_THREADS = Symbol.for('jeiger:social:business-threads');
