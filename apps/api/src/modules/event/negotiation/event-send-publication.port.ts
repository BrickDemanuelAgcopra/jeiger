/**
 * `EVENT_SEND_PUBLICATION` — publishing a draft for a send that may still be
 * refused (TASK-170 · `EVT-12`, PRD §12 q1263).
 *
 * The web used to publish (`POST /events/:id/publish`, which spends
 * `events.per_month`) and *then* send; a send refused for its terms left an
 * event published, and a month's allowance spent, that invited nobody.
 * `modules/costshare` now does both in one request, and needs three things
 * from the module that owns the row — and nothing else, which is why this is a
 * sibling of `EVENT_NEGOTIATION` rather than three more methods on it:
 *
 * - **publish, held**: every check `POST …/publish` makes, the row and its
 *   audit, and **no `event.published`**, so search, the feed and a group's
 *   members never hear of an event whose invitations did not go out;
 * - **announce** the held publish once the send succeeded (and start a
 *   repeating event's series, as the publish route does);
 * - **revert** it when the send was refused: back to `draft`, compared and set
 *   on the instant the held publish wrote, audited.
 *
 * A refused publish arrives as the HTTP answer `POST …/publish` gives (a 404, a
 * 409, the pipeline's 403), so the caller relays it untouched.
 */

import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';

/** Who publishes: the organizer the send is for, with the request's entitlement context. */
export interface SendPublicationActor {
  readonly userId: string;
  readonly entitlement: EntitlementContext;
}

/** What a held publish wrote, and what `announce` / `revert` are told. */
export interface HeldPublish {
  readonly eventId: string;
  readonly publishedAt: Date;
}

export interface EventSendPublicationPort {
  /** Publish a draft without announcing it. Throws the publish route's HTTP refusal. */
  publishForSend(actor: SendPublicationActor, eventId: string): Promise<HeldPublish>;
  /** The held publish's `event.published` and series start. Never throws. */
  announce(userId: string, held: HeldPublish): Promise<void>;
  /**
   * Back to `draft` — only if the row is still what the held publish wrote.
   * Answers whether it reverted; never throws, because it runs on the path of
   * an error that is the one the caller must see.
   */
  revert(userId: string, held: HeldPublish): Promise<boolean>;
}

export const EVENT_SEND_PUBLICATION = Symbol.for('jeiger:event:send-publication');
