/**
 * Domain events — the only way JEIGER modules talk to each other.
 *
 * CLAUDE.md: modules "communicate through service interfaces or domain events
 * on Redis Streams … never import another module's repository or read its
 * tables". This file fixes the envelope every stream message carries and the
 * closed set of event names, so a producer and a consumer in different modules
 * agree without sharing code.
 *
 * Every name below is taken from the design documents, not invented:
 *
 * | Event                          | Source          |
 * |--------------------------------|-----------------|
 * | `business.updated`             | PDD §11 (CDC)   |
 * | `business.claimed`             | `docs/IMPLEMENTATION_PLAN.md` P19 |
 * | `product.updated`              | PDD §11         |
 * | `profile.updated`              | PDD §11         |
 * | `event.published`              | PDD §11         |
 * | `group.updated`                | `docs/IMPLEMENTATION_PLAN.md` P21 |
 * | `event.sent`                   | PDD §8.5        |
 * | `event.participant.responded`  | PDD §8.4        |
 * | `event.confirmed`              | PDD §8.1, §8.5  |
 * | `event.cancelled`              | PDD §9.1        |
 * | `game.created`                 | PDD §9.1        |
 * | `rps.cycle_opened`             | PDD §9.2        |
 * | `rps.result`                   | PDD §9.1        |
 * | `match.created`                | PDD §10         |
 * | `match.updated`                | PDD §10, §14; `docs/IMPLEMENTATION_PLAN.md` P67 |
 * | `dating.swiped`                | PDD §10, §14; `docs/IMPLEMENTATION_PLAN.md` P66 |
 * | `dating.visibility_changed`   | PRD DATE-7; feature map §15 (Snooze, Incognito); P71 |
 * | `gift.redeemed`                | PDD §12         |
 * | `gift.updated`                 | PDD §14 ("every mutating endpoint … emits a domain event"); P76 |
 * | `settlement.updated`           | PDD §14; PDD §13 (Settlement); P77 |
 * | `subscription.changed`         | PDD §6 (cache invalidation) |
 * | `flag.updated`                 | PRD `FLAG-1`    |
 * | `user.mode_changed`            | PRD `AUTH-5`; P11 prompt |
 * | `taxonomy.updated`             | `docs/IMPLEMENTATION_PLAN.md` P16 |
 * | `media.updated`                | PDD §11 (CDC); feature map §17  |
 * | `media.reported`               | Feature map §17 ("Report image/video" → Moderation); `docs/IMPLEMENTATION_PLAN.md` P17 |
 * | `review.created`               | `docs/IMPLEMENTATION_PLAN.md` P22 |
 * | `collection.updated`           | `docs/IMPLEMENTATION_PLAN.md` P22 |
 * | `user.registered`              | PRD `AUTH-1`; `docs/IMPLEMENTATION_PLAN.md` P22 ("default collections created on registration") |
 * | `social.blocked`               | Feature map §19 ("block hides both directions everywhere") |
 * | `message.sent`                 | Feature map §24 ("CRM sync", "AI lead summary") |
 * | `conversation.updated`         | Feature map §24 ("lead status"); `docs/IMPLEMENTATION_PLAN.md` P24 |
 * | `call.updated`                 | PDD §14; PRD `SOC-3` (feature map §19 "Voice & video calls"); TASK-104a |
 * | `trust.action`                 | `docs/IMPLEMENTATION_PLAN.md` P25 ("each emits `trust.action`"); feature map §31 |
 * | `venue.booking.updated`        | `docs/IMPLEMENTATION_PLAN.md` P44 ("Emit `venue.booking.updated`"); PDD §8.5 |
 * | `rsvp.updated`                 | PDD §14 ("every mutating endpoint … emits a domain event"); P48 |
 * | `rsvp.waitlist_updated`        | PDD §14; PRD `RSVP-2` (feature map §14 "auto-promotion", "claim window"); P86a |
 * | `rsvp.attendance_recorded`     | PDD §14; PRD `RSVP-3` (feature map §14 "manual check-in", "statuses"); P86a |
 * | `api.payment.updated`          | PDD §14; PRD `MON-3` (feature map §39 "invoicing"); P91b |
 * | `partner.payment.updated`      | PDD §14; PRD `MON-3` (feature map §39 "pay monthly membership"); P106b |
 * | `data_licence.payment.updated` | PDD §14; PRD `MON-3` (feature map §39 "licensing terms"); TASK-106j |
 * | `sdk.payment.updated`          | PDD §14; PRD `MON-4` (feature map §39 "SDK license manager … revenue-share"); TASK-107d |
 * | `ticket.payment.updated`       | PDD §14; PRD `RSVP-4` (feature map §14 "Stripe checkout"); P86b |
 * | `ticket.order_updated`         | PDD §14; PRD `RSVP-4` (feature map §14 "refunds", "disputes"); P86b |
 * | `service_project.updated`      | PDD §14; PRD `SVC-1` (feature map §21 "project lifecycle"); P80 |
 * | `service_lead.updated`         | PDD §14; PRD `SVC-1` (feature map §21 "update lead status"); P80 |
 * | `service_appointment.updated`  | PDD §14; PRD `SVC-1` (feature map §21 "appointment scheduling"); P80 |
 * | `reservation.updated`          | PDD §14; PRD `RST-1` (feature map §22 "confirm/modify/cancel", "no-show tracking"); P81 |
 * | `waitlist.updated`             | PDD §14; PRD `RST-1` (feature map §22 "live status", "table-ready"); P81 |
 * | `cms.published`                | `docs/IMPLEMENTATION_PLAN.md` P90 ("`revalidateTag` on publish"); PDD §14 |
 * | `legal.accepted`               | PRD `CMS-1`; P90 ("legal acceptance recorded"); PDD §14 |
 *
 * Notification *triggers* (PDD §12: `event.invitation`, `rps.countdown`, …)
 * are deliberately **not** here. They are the notification engine's own
 * vocabulary, derived from these events; conflating the two would make every
 * module a publisher of notification concerns.
 */

import { z } from 'zod';
import { EntityIdSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';

export const DOMAIN_EVENT_NAMES = [
  /*
   * Account modes (PRD `AUTH-5`).
   *
   * Emitted when Date Mode is turned on or off. It is an event rather than a
   * service call because the effects belong to modules that do not exist yet
   * and must not be enumerated here: candidate generation drops the profile
   * (P65), match timers pause (P67), the search indexer removes the row (P21).
   * A toggle that had to call each of them would grow a dependency every time
   * the product added an effect.
   */
  'user.mode_changed',

  // Change-data-capture into OpenSearch (PDD §11)
  'business.updated',
  'product.updated',
  'profile.updated',
  'event.published',
  /*
   * P43 · `EVT-3`. Every write to a *published* event after the publish itself:
   * a new time, a new venue, a new theme. One name for all of them, for the
   * reason `business.updated` gives, with `payload.change` saying which part
   * moved. The indexer subscribes; P48 and P49 will, to tell attendees.
   */
  'event.updated',
  /*
   * The fifth CDC event, and the only one PDD §11 does not spell out.
   *
   * `docs/IMPLEMENTATION_PLAN.md` P21 names it in the same breath as the other
   * four — "CDC via event-bus consumers (`business.updated`, `product.updated`,
   * `event.published`, `group.updated`, `profile.updated`)" — which is the same
   * provenance `business.claimed` has from P19. It is catalogued in P21 rather
   * than in P42 because the indexer's subscription has to exist before the
   * publisher does: a consumer group that starts reading on the day groups ship
   * would miss every group created before it.
   *
   * One name for every write to a group, for the reason `business.updated`
   * gives: the consumers — the index, a cached page, the dashboard — all react
   * identically, and `payload.change` says which part moved.
   */
  'group.updated',

  /*
   * A listing acquired an owner (`BIZ-2`, feature map §8).
   *
   * Separate from `business.updated` because its consumers are not the CDC
   * ones: a claim starts an onboarding notification, opens the dashboard to a
   * new account and, from P26, begins a billing relationship — none of which
   * should wake for an edit to opening hours, and none of which the indexer
   * cares about. `business.updated` is published beside it for the index.
   *
   * Named by the P19 prompt, which lists `business.updated` and
   * `business.claimed` as this module's two events.
   */
  'business.claimed',
  /**
   * A business post went live (P82 · `PAGE-1`).
   *
   * Published after the transaction that set `status = 'published'` commits, so
   * a rolled-back publish announces nothing. Its consumers are the promotion
   * fan-out (which pages the business's followers) and, later, whatever surface
   * decides to carry a post — which is why this is an event rather than the
   * post service calling the notification module directly.
   *
   * Separate from `business.updated` for the reason `business.claimed` is: the
   * CDC consumers that reindex a listing do not care that it posted, and a
   * consumer that had to read `payload.change` to find out would be told about
   * every hours edit as well.
   */
  'business.post_published',

  // Event and cost-share lifecycle (PDD §8)
  'event.sent',
  'event.participant.responded',
  'event.confirmed',
  'event.cancelled',

  // Rock-Paper-Scissors (PDD §9)
  'game.created',
  'rps.cycle_opened',
  'rps.result',

  // Dating (PDD §10)
  'match.created',
  /*
   * P67 · `DATE-4`. Everything that happens to a match after it exists — the
   * first move, an extend, the expiry, a rematch, an unmatch, a pause and a
   * resume of the timer — under one name with `payload.change` saying which
   * (the `event.updated` shape). Payload `{ matchId, userIds, change,
   * expiresAt }`: ids and the instant, never a name, never a rule input.
   */
  'match.updated',

  /*
   * The vocabulary changed (`TAX-1`..`TAX-4`, `PROF-3`).
   *
   * One name for every taxonomy write — a category, a topic, an attribute, a
   * category's feature eligibility, a catalogue item, a profile field — because
   * every consumer of it reacts the same way: P21 reindexes what the change
   * touched, and P28's cached navigation revalidates. Six names would mean six
   * subscriptions doing one thing. `subject.type` says which table moved.
   */
  'taxonomy.updated',

  /*
   * Media (`MED-1`, feature map §17).
   *
   * `media.updated` is a CDC event of the same kind as the four above: a
   * business, product, group or event carries its gallery into the search index
   * and into a cached page, and both have to know when a photo was approved,
   * rejected, reordered or deleted. One name for every one of those, for the
   * reason `taxonomy.updated` gives — the consumers all react the same way, and
   * `subject` says which media item moved.
   *
   * `media.reported` is separate because its consumer is not: feature map §17's
   * Super Admin column routes a reported image into Trust & Safety, and P25
   * opens a case from it. Folding it into `media.updated` would mean the
   * indexer waking for every report and the case queue filtering every
   * reorder.
   */
  'media.updated',
  'media.reported',

  /*
   * An account came into existence (`AUTH-1`).
   *
   * The one event name in this file that no design document writes down, and it
   * is here because P22's acceptance criterion — "**default collections created
   * on registration**" — cannot be met without it. `modules/content` may not
   * read `users`, and `modules/identity` may not know that collections exist;
   * an event is the only mechanism CLAUDE.md leaves, and creating the two rows
   * lazily on first read instead would mean an account that never opens the tab
   * never has them — which `COL-2`'s "gift from a shared Wishlist" would then
   * trip over.
   *
   * Published **after the transaction commits**, from all three creation paths
   * (email, phone, social): an event announcing a user that rolled back would
   * be worse than a missing one. Consumers must be idempotent, as every
   * consumer of an at-least-once bus must (ADR-003), and `collections`' partial
   * unique index is what makes that true rather than a comment asking for it.
   *
   * The payload carries the account's `userType` and country and nothing that
   * goes stale — no address, no display name. A consumer that needs those asks
   * the module that owns them.
   */
  'user.registered',

  /*
   * Reviews and collections (`REV-1`, `COL-1`, feature map §16, §18).
   *
   * `review.created` fires on the *first* review a person writes about an
   * entity, not on every edit: its consumers are the owner's notification and
   * the search document's rating, and an edit that changes a four to a five is
   * carried by the aggregate the indexer re-reads rather than by a second
   * "somebody reviewed you". The payload names the reviewed entity, because a
   * consumer keying on `subject` alone would know only a review id.
   *
   * `collection.updated` is one name for every write to a collection — created,
   * renamed, made public, item added or removed, collaborator joined — for the
   * reason `business.updated` and `taxonomy.updated` give: the consumers (a
   * follower's feed, a cached public page, an editorial slot) all react the
   * same way, and `payload.change` says which part moved.
   */
  'review.created',
  'collection.updated',

  /*
   * The social graph and messaging (`SOC-1`, `INB-1`, feature map §19, §24).
   *
   * `social.blocked` exists because feature map §19 says a block "hides both
   * directions **everywhere** — search, dating, groups, events", and those are
   * four modules that must not read `user_blocks`. Most of them ask
   * `SOCIAL_GRAPH` at query time; the ones that hold a *derived* copy of the
   * graph — the `people_index` documents of P65, a cached candidate list —
   * cannot, because a block has to take effect on an index that was built
   * yesterday. So the event is what invalidates them. Its payload carries both
   * account ids and whether the block was placed or lifted; it deliberately
   * carries no reason, because why somebody blocked someone is not
   * broadcastable.
   *
   * `message.sent` is the CRM-sync seam feature map §24 asks for and the
   * trigger P84's lead summaries hang off. It carries ids and never the body:
   * a message body on a Redis stream that every module's consumer group can
   * read is the one place private text should not be.
   *
   * `conversation.updated` is one name for every change to a thread that is not
   * a new message — opened, renamed, a participant added or gone, a business
   * thread's status moved — for the reason `collection.updated` is one name:
   * the consumers all react the same way and `payload.change` says which part
   * moved. P101b adds `subjectType` — `null` for a thread a person opened, the
   * subject's type for one the platform opened about a lead or a booking — so
   * a consumer can tell a customer's new conversation from a system thread.
   */
  'social.blocked',
  'message.sent',
  'conversation.updated',
  /*
   * TASK-104a · `SOC-3`. A call rang, was answered or ended. Subject `call`;
   * payload `{ callId, conversationId, callerId, calleeId, media, status,
   * endReason }` — ids and the state, never an SDP, a candidate or an address.
   * Its first consumer is the `/ws/chat` relay that tells both people's
   * sockets (a transition made by the worker's timer has no socket server of
   * its own); TASK-104c's analytics facts are the second.
   */
  'call.updated',

  /*
   * An enforcement decision was taken (`TS-2`, feature map §31 row 3).
   *
   * One name for all thirteen actions, and the reason is the reason
   * `collection.updated` is one name: the consumers react to *their own* entry
   * in `payload.action` and ignore the rest, so thirteen names would be
   * thirteen subscriptions where a `switch` does.
   *
   * It is how `modules/trust` reaches the state it may not write. Suspending an
   * account is `users.status`, which belongs to `identity`; revoking a badge is
   * `user_badges`, which belongs to `profile`; cancelling an event and
   * refunding attendees belong to modules that do not exist yet. The case
   * records the decision and audits it; this event is what carries it out. A
   * consumer that is absent from a process is an action recorded and not
   * delivered — which the case row says, in `actions_json[].delivered`, rather
   * than leaving somebody to infer it.
   *
   * It carries ids, a reason string an operator typed, and no evidence: a
   * Redis stream every consumer group can read is not where a reporter's
   * account of what happened belongs.
   */
  'trust.action',

  /*
   * A venue booking was requested, decided or withdrawn (`EVT-4`, `RST-4`,
   * PDD §8.5).
   *
   * One name for every status change, for the reason `collection.updated` is
   * one name: its consumers — P45's estimated cost, which reads the venue's
   * price once it has agreed; P54's bookings calendar; P92's commission
   * attribution — react to `payload.status` and ignore the rest. The payload is
   * ids, the status and the slot; never the business's note, which is
   * correspondence addressed to one organizer.
   */
  'venue.booking.updated',

  /*
   * P48 · `RSVP-1`. Every write to an RSVP: a response, a cancellation, an
   * organizer adding, removing or changing a guest count. PDD §14 requires a
   * domain event from every mutating endpoint; one name for all of them, with
   * `payload.status` saying where the RSVP now stands. Ids and the status only —
   * never an answer, which is what an attendee told one organizer.
   */
  'rsvp.updated',

  /*
   * P65 · `DATE-2`. A person changed their dating filters. PDD §14 requires a
   * domain event from every mutating endpoint, and this one has a consumer:
   * the candidate's own age band and seeking answer are on their
   * `people_index` document (the mutual-fit filter reads them), so the search
   * CDC consumer reindexes the account. Subject `user`; payload `{ userId }`
   * and nothing else — a filter is a preference, and a preference on a stream
   * every consumer group can read is a disclosure.
   */
  'dating.preferences_updated',

  /*
   * P66 · `DATE-1`. A person liked, passed on, or backtracked a pass on
   * another person. One name for the three, with `payload.action` saying
   * which (the `rsvp.updated` shape) — PDD §14 requires an event from every
   * mutating endpoint, and a pass and a backtrack are mutations. Payload
   * `{ actorId, targetId, action, mutual }`: `mutual` is whether the target
   * holds a live like on the actor at the moment of the write, which is what
   * P67 subscribes to in order to create the match (`match.created` is P67's,
   * and it re-verifies through the `DATING_LIKES` port because an envelope can
   * arrive late). Ids and the action only — never the quota, never a reason.
   */
  'dating.swiped',

  /*
   * P71 · `DATE-7`. A dater snoozed, woke, or turned Incognito on or off.
   * The search CDC consumer reindexes them (a snoozed document is not
   * searchable). Subject `user`; payload `{ userId, change }` with `change`
   * one of `snoozed | unsnoozed | incognito_on | incognito_off` — never the
   * status or the duration, which are the dater's own business.
   */
  'dating.visibility_changed',

  // Commerce, entitlement and flags
  /*
   * P76 · `HOME-5`. A business redeemed a gift. Subject `gift`; payload
   * `{ giftId, productId, businessId }` — ids only, never the code, the
   * sender or the recipient.
   */
  'gift.redeemed',
  /*
   * P76 · `HOME-5`, `COL-2`. Any other change to a gift, with
   * `payload.change` saying which (`sent | cancelled | refunded | expired |
   * disputed | reinstated | charged_back`) — the `rsvp.updated` shape.
   * `sent` is the moment the payment succeeded and the recipient was told;
   * `modules/business` counts it on the product (`HOME-6`). Payload
   * `{ giftId, productId, businessId, change, fromWishlist }`.
   */
  'gift.updated',
  /*
   * P77 · `CS-8`, `PAY-3`. Anything that happens to an event's settlement or one
   * of its charges, with `payload.change` saying which (`opened | collecting |
   * charge_paid | charge_action_required | charge_unpaid | collected | held |
   * released | paid_out | refunded | cancelled`). Subject `settlement`; payload
   * `{ settlementId, eventId, change, chargeId? }` — ids only, never an amount
   * or a payer.
   */
  'settlement.updated',
  /*
   * P79 · `ADS-1`, `ADS-2`. Anything that happens to a campaign or promotion,
   * with `payload.change` saying which (`created | updated | submitted |
   * approved | rejected | paused | resumed | suspended | reinstated |
   * completed | cancelled | paid`). Subject `ad_campaign`; payload
   * `{ campaignId, owner: { type, id }, kind, subjectType, subjectId, change }`
   * — ids only, never a bid.
   *
   * P87a widened it twice. `owner` replaced `businessId` because an Event Boost
   * may be an organizer's. And the **promoted subject** is now on the envelope
   * because `SRCH-4`'s `featured` term reads "somebody paid for this to rank
   * higher": the search indexer re-reads the event when a boost goes live and
   * again when its window closes, and it cannot ask which event a campaign
   * promotes without reading `ad_campaigns`, which is the module rule.
   */
  'ad_campaign.updated',
  /*
   * P79. Commerce saw a payment for advertising settle: an `ad_spend` invoice
   * charge or a `boost` promotion purchase. Subject `transaction`; payload
   * `{ transactionId, type, status, reference }` where `reference` is the
   * invoice or campaign id the ads module set in the intent's metadata. It is
   * how the ads module learns an outcome without reading `transactions`.
   */
  'ad.payment.updated',
  /*
   * P91b · `MON-3`. Commerce saw a payment for a public API invoice settle
   * (ledger type `api_overage`). Subject `transaction`; payload
   * `{ transactionId, status, reference }` where `reference` is the invoice id
   * the public API module set in the intent's metadata — `ad.payment.updated`'s
   * shape, for its reason: an off-session charge is cited on the invoice only
   * after the intent exists. The billing run's reconciliation, not this, is
   * the guarantee.
   */
  'api.payment.updated',
  /*
   * P106b · `MON-3`. Commerce saw a payment for a Certified Partner Program
   * statement settle (ledger type `partner_statement`). Subject `transaction`;
   * payload `{ transactionId, status, reference }` where `reference` is the
   * statement id the partners module set in the intent's metadata —
   * `api.payment.updated`'s shape and reason. The billing run's reconciliation
   * is the guarantee.
   */
  'partner.payment.updated',
  /*
   * TASK-106j · `MON-3`. Commerce saw a payment for a data licence invoice
   * settle (ledger type `data_licence`). Subject `transaction`; payload
   * `{ transactionId, status, reference }` where `reference` is the invoice id
   * data licensing set in the intent's metadata — `partner.payment.updated`'s
   * shape and reason. The billing run's reconciliation is the guarantee.
   */
  'data_licence.payment.updated',
  /*
   * TASK-107d · `MON-4`. Commerce saw a payment for an SDK licence invoice or
   * rev-share statement settle (ledger type `sdk_licence`). Subject
   * `transaction`; payload `{ transactionId, status, reference }` where
   * `reference` is the invoice id SDK licensing set in the intent's metadata —
   * `data_licence.payment.updated`'s shape. The billing run's reconciliation is
   * the guarantee.
   */
  'sdk.payment.updated',
  /*
   * P80 · `SVC-1`. A Request-a-Quote project changed (`change`: `sent | resent
   * | hired | closed | cancelled | expired | broadcast`). Subject
   * `service_project`; payload `{ projectId, userId, categoryId, status, change }`
   * — ids only, never the description or the answers.
   */
  'service_project.updated',
  /*
   * P80. A lead changed (`change`: `delivered | viewed | quoted | declined | won
   * | lost | cancelled | responded`). Subject `service_lead`; payload
   * `{ leadId, projectId, businessId, source, status, change }` — never a price.
   */
  'service_lead.updated',
  /*
   * P80. An appointment was requested or decided. Subject `service_appointment`;
   * payload `{ appointmentId, businessId, userId, leadId, status }`.
   */
  'service_appointment.updated',
  /*
   * P81. A reservation changed (`change`: `held | confirmed | modified |
   * arrived | seated | completed | cancelled | no_show | expired`). Subject
   * `reservation`; payload `{ reservationId, businessId, userId, status,
   * change, source, partySize }` — never a name, a number or a fee.
   */
  'reservation.updated',
  /*
   * P81. A waitlist party changed (`change`: `joined | notified | seated |
   * no_show | cancelled | removed`). Subject `waitlist_party`; payload
   * `{ partyId, businessId, userId, status, change, source, partySize }`.
   */
  'waitlist.updated',
  /*
   * P101b · `AIP-1`, `ADS-3`. The AI receptionist took a message or qualified
   * a lead on a call (`outcome`: `message | lead`) — the act its owner notice
   * tells the business about, and what an organization's lead routing hears.
   * Subject `receptionist_call`; payload `{ callId, businessId, outcome }` —
   * never the caller, the number or the message.
   */
  'receptionist.message_taken',
  /*
   * P86a · `RSVP-2`. An event waitlist entry changed (`change`: `joined |
   * offered | claimed | expired | cancelled | removed | reordered`). Subject
   * `event_waitlist_entry`; payload `{ entryId, eventId, userId, status,
   * change, guests }` — never a position, which is a fact about everybody
   * else in the queue and not about this entry.
   */
  'rsvp.waitlist_updated',
  /*
   * P86a · `RSVP-3`. Somebody was checked in, marked a no-show, or had either
   * undone. Subject `rsvp`; payload `{ rsvpId, eventId, userId, attendance,
   * method }`. `attendance` is null when a mistake was cleared, which is the
   * `rsvp.updated` shape: one name, and the payload says where it now stands.
   */
  'rsvp.attendance_recorded',
  /*
   * P86b · `RSVP-4`. Commerce saw a payment for a ticket order settle. Subject
   * `transaction`; payload `{ transactionId, orderId, status }`, where
   * `orderId` is what `modules/rsvp` put in the intent's metadata and Stripe
   * signed back. `AdPaymentAnnouncer`'s shape, and the same reason: a module
   * outside `commerce` learns an outcome without reading `transactions`, and
   * without `commerce` importing it.
   *
   * Best-effort, like every commerce announcement — the guarantee is
   * `ticket-order-settle`, a delayed job that re-reads the ledger row through
   * `LEDGER`, so a lost envelope costs a minute rather than a ticket.
   */
  'ticket.payment.updated',
  /*
   * P86b · `RSVP-4`. A ticket order changed (`change`: `placed | paid |
   * cancelled | refunded | disputed | charged_back`) — the `rsvp.updated`
   * shape. Subject `ticket_order`; payload `{ orderId, eventId, userId, status,
   * change, quantity }`. Never a price and never a code: what something cost is
   * the ledger's, and a consumer that needed it would be reading somebody
   * else's money.
   */
  'ticket.order_updated',
  /*
   * P103a · `RSVP-5`. A dues charge moved at the processor — `commerce`'s
   * `DuesPaymentAnnouncer`, from the `payment_intent.*` and `charge.dispute.*`
   * handlers. Subject `transaction`; payload `{ transactionId, status }` — the
   * `ticket.payment.updated` shape and for its reason. Best-effort: the dues
   * sweep re-reads every in-flight charge through `LEDGER.findById`.
   */
  'dues.payment.updated',
  /*
   * P103b · `RSVP-5`. A donation moved at the processor — `commerce`'s
   * `DonationPaymentAnnouncer`, from the `payment_intent.*` and
   * `charge.dispute.*` handlers. Subject `transaction`; payload
   * `{ transactionId, status }` — the `dues.payment.updated` shape and for its
   * reason. Best-effort: the fundraising sweep re-reads every open donation
   * through `LEDGER.findById`.
   */
  'donation.payment.updated',
  /*
   * TASK-241d · `EVT-22`. An organizer's court payment moved at the processor —
   * `commerce`'s `VenueBookingPaymentAnnouncer`, from the `payment_intent.*`
   * handler. Subject `transaction`; payload `{ transactionId, status }`, the
   * donation shape. Best-effort: the restaurant's sweep re-reads open payments
   * through `LEDGER.findById`.
   */
  'venue.booking.payment.updated',
  /*
   * TASK-244c · `TRN-5`. A player's share of a paid tournament entry moved at
   * the processor — `commerce`'s `TournamentEntryPaymentAnnouncer`, from the
   * `payment_intent.*` handler. Subject `transaction`; payload
   * `{ transactionId, status }`, the donation shape. Best-effort: the
   * tournament sweep re-reads open shares through `LEDGER.findById`.
   */
  'tournament.entry.payment.updated',
  /*
   * TASK-248d · `TRN-12` (q1453). A tournament match's result became final
   * (confirmed, ruled, auto-confirmed, corrected) — `tournament`'s
   * `TournamentMatchService`, after its commit, for every `result_final`
   * notice. Subject `tournament_match`; payload `{ tournamentId, matchId,
   * resultId }`, ids only. Its first consumer is the JEIGER rating, which
   * enqueues one job per match (the match id is the idempotency key, so a
   * redelivered envelope records the match once). Best-effort: the tournament
   * sweep records final matches the event missed.
   */
  'tournament.match.final',
  /*
   * P90 · `CMS-1`. A CMS document went live, was republished, was taken down
   * or was deleted (`action`: `published | unpublished | deleted`). Subject
   * `cms_document`; payload `{ type, key, action, version, tags }` — `tags`
   * are `cmsCacheTagsFor(type, key)`, what a surface's cache must drop. Its
   * first consumer is the revalidation job the publisher enqueues beside it;
   * the event is here for everything else (the indexer, once a page is
   * searchable).
   */
  'cms.published',
  /*
   * P90 · `CMS-1`. An account accepted a version of a legal document. Subject
   * `legal_acceptance`; payload `{ userId, kind, version }`. Never an address
   * and never a device: what was agreed to, and by which account.
   */
  'legal.accepted',
  'subscription.changed',
  'flag.updated',
] as const;

export const DomainEventNameSchema = z.enum(DOMAIN_EVENT_NAMES);
export type DomainEventName = z.infer<typeof DomainEventNameSchema>;

/**
 * Who caused the event.
 *
 * `system` covers scheduler- and worker-originated events (a forfeit resolved
 * by the BullMQ delayed job has no acting user) so `actor` is never a lie.
 */
export const EventActorSchema = z
  .object({
    type: z.enum(['user', 'business', 'admin', 'system']),
    id: IdSchema.optional(),
  })
  .strict();
export type EventActor = z.infer<typeof EventActorSchema>;

/**
 * The entity the event is about — what a consumer keys its idempotency on.
 *
 * `EntityIdSchema` rather than `IdSchema`: not every subject has a surrogate
 * key. `flag.updated` is about a `feature_flags` row, whose identity *is* its
 * key (`masonry_home_v2`), and requiring a uuid would leave an event this file
 * already declares unpublishable.
 */
export const EventSubjectSchema = z
  .object({
    type: z.string().min(1),
    id: EntityIdSchema,
  })
  .strict();
export type EventSubject = z.infer<typeof EventSubjectSchema>;

/**
 * Build the envelope for one event name and payload shape.
 *
 * `version` is per event name, so a payload can gain a required field by
 * publishing v2 alongside v1 until every consumer has moved.
 *
 * `correlationId` threads one user action across modules; `causationId` names
 * the event that directly produced this one, which is what makes an event
 * chain (`rps.result` → `event.confirmed` → settlement) reconstructable in the
 * logs.
 */
const envelopeFields = {
  id: IdSchema,
  version: z.int().positive().default(1),
  occurredAt: IsoDateTimeSchema,
  actor: EventActorSchema,
  subject: EventSubjectSchema,
  correlationId: z.string().optional(),
  causationId: z.string().optional(),
} as const;

export function domainEvent<TName extends DomainEventName, TPayload extends z.ZodType>(
  name: TName,
  payload: TPayload,
) {
  return z.strictObject({ ...envelopeFields, name: z.literal(name), payload });
}

/**
 * The open envelope, for code that handles any event without caring which —
 * the Redis Streams consumer loop, the audit sink, the dead-letter inspector.
 */
export const DomainEventEnvelopeSchema = z.strictObject({
  ...envelopeFields,
  name: DomainEventNameSchema,
  payload: z.unknown(),
});

export type DomainEventEnvelope = z.infer<typeof DomainEventEnvelopeSchema>;
