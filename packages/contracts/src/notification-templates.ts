/**
 * The notification template catalogue (`NOT-1`).
 *
 * The same arrangement as `CONFIG_KEYS` and `FLAG_KEYS`: this file is not the
 * `notification_templates` table, it is the *set of keys that table may hold*.
 * A template exists because code fires a trigger, so the key ships with that
 * code, and the Super Admin owns the copy, the channels, the delay, the
 * throttle and the enabled switch — without a deploy.
 *
 * Every key here is a row of feature map §32. The six families are its six
 * trigger-family rows, and the examples inside each family are that row's own
 * "Examples" column read left to right, so the mapping back to the document
 * survives review:
 *
 * | Family            | §32 examples                                                            |
 * |-------------------|-------------------------------------------------------------------------|
 * | `account`         | registration, verification, security alert, deletion, billing failure, renewal (+ OTP, from the P09 prompt and `AUTH-1`) |
 * | `reviews_content` | new review, reply, comment, like, new photo, discussion, Q&A answer, moderation result (+ the collection collaboration invite §18 asks for and §32 gives no family) |
 * | `business`        | lead, quote reply, message, reservation confirm/reminder, waitlist/table ready, ad threshold, approval |
 * | `events`          | new event, update, cancel, reminder, RSVP confirm, waitlist promotion and expiry, join request/approval, organizer broadcast, saved-event update |
 * | `dating`          | new match, message, new like, expiring match, profile activity, SuperSwipe received |
 * | `new`             | PDD §12's new trigger family, verbatim: `event.invitation`, `event.counter_proposal`, `event.decision`, `rps.challenge`, `rps.accepted`, `rps.declined`, `rps.cycle_opened`, `rps.countdown`, `rps.result`, `gift.received`, `gift.redeemed`, `wishlist.item_gifted` |
 *
 * **`placeholder` is the honest half of this file.** P09 owns the Account
 * family: those seven templates ship with English copy and `enabled: true`.
 * Every other key is catalogued — so the preference screen, the admin template
 * list and the trigger's own type-checking all exist today — but is seeded as a
 * *disabled row with an empty body*, because the copy belongs to the prompt that
 * builds the feature (P22 reviews, P44 business inbox, P43/P46 events, P65–P69
 * dating, P46/P60/P76 the new family). Writing marketing copy for a feature that
 * does not exist would be inventing requirements, and a template that looks
 * ready but has never been fired is worse than one that is visibly pending.
 *
 * The rule cuts both ways, which is why there is one non-Account key with copy:
 * **`business.submission_verify`, shipped by P19**, the prompt that fires it. A
 * catalogued-but-empty template there would mean an add-a-business submission
 * whose verification link can never be sent — a broken flow rather than a
 * pending one.
 *
 * **`transactional` is a legal and functional distinction, not a convenience.**
 * A transactional template ignores the user's category preference: a
 * verification link the user cannot receive because they muted "account" email
 * makes the account unverifiable, and an OTP is the second factor of a login the
 * user is performing right now. Suppression (a bounce, a complaint, an
 * unsubscribe) is *never* ignored — see `docs/adr/ADR-016-notification-engine.md`.
 */

import {
  NOTIFICATION_CHANNELS,
  type NotificationCategory,
  type NotificationChannel,
} from './notifications.js';

export interface NotificationTemplateDefinition {
  /** `<family>.<trigger>` — the key the code fires and the table is keyed by. */
  readonly key: string;
  readonly category: NotificationCategory;
  readonly description: string;
  /** Where the key comes from — checked by review, not decoration. */
  readonly source: string;
  /**
   * The channels this trigger fans out to when the administrator has not
   * narrowed it. A channel absent here has no seeded row, so it never sends.
   */
  readonly channels: readonly NotificationChannel[];
  /**
   * The Handlebars variables the trigger must supply. Checked against the
   * trigger's payload before rendering, so a missing `{{code}}` is a refused
   * trigger rather than an email that says "Your code is .".
   */
  readonly variables: readonly string[];
  /** Ignores the user's category preference. Suppression still applies. */
  readonly transactional: boolean;
  /** Catalogued but not yet written: seeded disabled, with an empty body. */
  readonly placeholder: boolean;
}

/** Identity, pinning the literal key so `NotificationTemplateKey` is closed. */
function define<const TKey extends string>(
  definition: NotificationTemplateDefinition & { readonly key: TKey },
): NotificationTemplateDefinition & { readonly key: TKey } {
  return definition;
}

/** Every non-Account family shares these two, so they are written once. */
const pending = { transactional: false, placeholder: true, variables: [] } as const;

/*
 * ---------------------------------------------------------------------------
 * Account — implemented by P09. Copy in `en`, enabled, transactional.
 * ---------------------------------------------------------------------------
 */

const accountTemplates = [
  define({
    key: 'account.registration',
    category: 'account',
    description: 'Welcome message sent once an account has been created.',
    source: 'Feature map §32 (Account: "registration"); P09 prompt',
    channels: ['email', 'inbox'],
    variables: ['displayName'],
    transactional: true,
    placeholder: false,
  }),
  define({
    key: 'account.verification',
    category: 'account',
    description: 'Email-address verification link (AUTH-1, AUTH-3).',
    source: 'Feature map §32 (Account: "verification"); PRD AUTH-1',
    channels: ['email'],
    variables: ['displayName', 'verifyUrl', 'expiresInHours'],
    transactional: true,
    placeholder: false,
  }),
  define({
    key: 'account.email_change',
    category: 'account',
    description: 'Confirmation link for a new address, sent to the new address (AUTH-3).',
    // Feature map §32 does not list it and PRD AUTH-3 does not name it either;
    // what asks for it is feature map §1's "Email verification | Verify" row on
    // an account that already has an address. It is a separate key rather than
    // a second use of `account.verification` because the two go to different
    // places — this one to an address the account does not yet own — and an
    // operator editing the welcome-verification copy must not silently reword
    // the one that moves a recovery credential.
    //
    // The *notice* to the old address is deliberately not a key of its own:
    // "your address was changed" is what `account.security_alert` is for, and a
    // second template saying the same thing is a second thing to keep in step.
    source: 'Feature map §1 (Email verification); PRD AUTH-3; P30 prompt',
    channels: ['email'],
    variables: ['displayName', 'confirmUrl', 'expiresInHours'],
    transactional: true,
    placeholder: false,
  }),
  define({
    key: 'account.password_reset',
    category: 'account',
    description: 'Single-use password-reset link (AUTH-3).',
    // Feature map §32 lists the Account family's examples and this is not among
    // them, but PRD AUTH-3 requires password reset and a reset with no way to
    // send the link is not a feature. Added by P10, which is the prompt that
    // fires it.
    source: 'PRD AUTH-3 ("password reset"); P10 prompt ("verification + reset via P09 templates")',
    channels: ['email'],
    variables: ['displayName', 'resetUrl', 'expiresInMinutes'],
    transactional: true,
    placeholder: false,
  }),
  define({
    key: 'account.otp',
    category: 'account',
    description:
      'One-time passcode for phone verification and login. The SMS channel is the primary ' +
      'delivery and P11 adds the voice fallback (Telnyx since TASK-111) on top of the same template.',
    source: 'P09 prompt ("Twilio (SMS + voice OTP)"); PRD AUTH-1, AUTH-2',
    channels: ['sms', 'email'],
    variables: ['code', 'expiresInMinutes'],
    transactional: true,
    placeholder: false,
  }),
  define({
    key: 'account.security_alert',
    category: 'account',
    description: 'A sign-in from a new device, or a change to a security setting.',
    source: 'Feature map §32 (Account: "security alert"); PRD AUTH-4',
    channels: ['email', 'inbox'],
    variables: ['displayName', 'eventDescription', 'occurredAt', 'ipCity'],
    transactional: true,
    placeholder: false,
  }),
  define({
    key: 'account.deletion',
    category: 'account',
    description:
      'Account deletion requested: states the 28-day restore window before erasure (AUTH-8).',
    source: 'Feature map §32 (Account: "deletion"); PRD AUTH-8',
    channels: ['email'],
    variables: ['displayName', 'restoreUntil', 'restoreUrl'],
    transactional: true,
    placeholder: false,
  }),
  define({
    key: 'account.data_export_ready',
    category: 'account',
    description:
      'A requested GDPR/CCPA data export has been built and can be downloaded until it expires ' +
      '(AUTH-6).',
    // Feature map §32 does not list it, and PRD AUTH-6 requires "a signed,
    // expiring download" — a download nobody is told about is not one. Added by
    // P12, the prompt that fires it.
    source: 'PRD AUTH-6 ("GDPR/CCPA data export"); P12 prompt ("signed, expiring download")',
    channels: ['email'],
    variables: ['displayName', 'downloadUrl', 'expiresAt'],
    transactional: true,
    placeholder: false,
  }),
  define({
    key: 'account.recovery_request',
    category: 'account',
    description:
      'Acknowledges a support-assisted account recovery request, without confirming whether the ' +
      'identifier matched an account.',
    source: 'Feature map §1 ("Account recovery via support"); P12 prompt',
    channels: ['email'],
    variables: ['referenceId'],
    transactional: true,
    placeholder: false,
  }),
  define({
    key: 'account.billing_failure',
    category: 'account',
    description: 'A subscription payment was declined and the plan is at risk.',
    source: 'Feature map §32 (Account: "billing failure"); PRD PLAN-3',
    channels: ['email', 'inbox'],
    variables: ['displayName', 'planName', 'amount', 'retryOn', 'billingUrl'],
    transactional: true,
    placeholder: false,
  }),
  define({
    key: 'account.renewal',
    category: 'account',
    description: 'A subscription is about to renew, with the amount and the date.',
    source: 'Feature map §32 (Account: "renewal"); PRD PLAN-3',
    channels: ['email', 'inbox'],
    variables: ['displayName', 'planName', 'amount', 'renewsOn', 'billingUrl'],
    transactional: true,
    placeholder: false,
  }),
  /*
   * P77 · `CS-8`, `PAY-3`. Money a person owes or was charged for an event's
   * cost share. Transactional, as the billing notices are: a payer who muted
   * "account" email must still be told what they owe and what they paid. The
   * pay link (`{{{payUrl}}}`, a bearer token) rides the **email and SMS only**;
   * push and inbox link the signed-in `/settlements/:chargeId` (the P46 rule).
   */
  define({
    key: 'account.settlement_payment_due',
    category: 'account',
    description: 'Your share of an event is due: pay it through the link.',
    source: 'PRD CS-8, PAY-3; PDD §13 (Settlement); P77 prompt ("hosted pay link with reminders")',
    channels: ['email', 'sms', 'push', 'inbox'],
    variables: ['chargeId', 'eventTitle', 'amount', 'hoursLeft', 'payUrl', 'declined'],
    transactional: true,
    placeholder: false,
  }),
  define({
    key: 'account.settlement_charged',
    category: 'account',
    description: 'Your share of an event was charged.',
    source: 'PRD CS-8, PAY-3; PDD §13 (Settlement)',
    channels: ['email', 'push', 'inbox'],
    variables: ['chargeId', 'eventTitle', 'amount', 'decidedByRps'],
    transactional: true,
    placeholder: false,
  }),
  define({
    key: 'account.settlement_refunded',
    category: 'account',
    description: 'Your share of a cancelled event was refunded.',
    source: 'PRD CS-8 ("refunds"); PDD §20 ("venue refund rules")',
    channels: ['email', 'push', 'inbox'],
    variables: ['chargeId', 'eventTitle', 'amount', 'retained'],
    transactional: true,
    placeholder: false,
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Reviews & content — feature map §32 row 2. Copy belongs to P22, P50, P83, P85.
 * ---------------------------------------------------------------------------
 */

const reviewsContentTemplates = [
  /*
   * P22 fires these two, so P22 writes their copy — the rule this file's header
   * states and `business.submission_verify` already demonstrates. Neither is
   * transactional: telling a business that somebody gave it three stars is
   * exactly the kind of message a person is entitled to mute.
   *
   * `rating` is a *rendered* string rather than a number, because a template is
   * Handlebars and `{{rating}}/{{scaleMax}}` in nine locales is a formatting
   * decision the trigger already has to make once.
   */
  define({
    key: 'reviews_content.new_review',
    category: 'reviews_content',
    description: 'Someone reviewed a business, product, event or group you own.',
    source: 'Feature map §32 (Reviews & content: "new review"); PRD REV-1; P22 prompt',
    channels: ['email', 'push', 'inbox'],
    variables: ['entityName', 'reviewerName', 'rating', 'reviewUrl', 'businessId'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'reviews_content.reply',
    category: 'reviews_content',
    description: 'An owner replied to your review.',
    source: 'Feature map §32 (Reviews & content: "reply"); PRD REV-1; P22 prompt',
    channels: ['push', 'inbox'],
    variables: ['entityName', 'reviewUrl'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * The one key P22 adds to the catalogue, and the one row of feature map §32
   * that does not name it.
   *
   * §18 requires "collaborative (invite/remove), **notifications**" and §32
   * gives collections no family of their own. `reviews_content` is where it
   * belongs — the family is "reviews **& content**", and a collection is
   * content — rather than in `account`, whose members are all about the
   * account itself and are all transactional. Filing it under `account` would
   * make an invitation ignore the recipient's preferences, which is precisely
   * backwards for an invitation.
   */
  define({
    key: 'reviews_content.collection_invite',
    category: 'reviews_content',
    description: 'Someone invited you to collaborate on a collection.',
    source:
      'Feature map §18 ("collaborative (invite/remove), notifications"); §32 row 2; P22 prompt',
    channels: ['email', 'push', 'inbox'],
    variables: ['inviterName', 'collectionName', 'collectionUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'reviews_content.comment',
    category: 'reviews_content',
    description: 'Someone commented on your content.',
    source: 'Feature map §32 (Reviews & content: "comment")',
    channels: ['push', 'inbox'],
    // P50 fires it from `modules/event`: a comment to the event's organizer, a reply
    // to the parent comment's author. `isReply` is `'yes'` or `''`, for the built-in `if`.
    variables: ['actorName', 'subjectTitle', 'commentUrl', 'isReply'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'reviews_content.like',
    category: 'reviews_content',
    description: 'Someone liked your content.',
    source: 'Feature map §32 (Reviews & content: "like")',
    channels: ['push', 'inbox'],
    // P50 fires it for a like on an event comment, a group discussion or a reply, once
    // per liker per post (the idempotency key), to the post's author.
    variables: ['actorName', 'subjectTitle', 'contentUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'reviews_content.new_photo',
    category: 'reviews_content',
    description: 'A new photo was added to something you follow.',
    source: 'Feature map §32 (Reviews & content: "new photo")',
    channels: ['push', 'inbox'],
    ...pending,
  }),
  define({
    key: 'reviews_content.discussion',
    category: 'reviews_content',
    description: 'A new post or reply in a group discussion you follow.',
    source: 'Feature map §32 (Reviews & content: "discussion")',
    channels: ['email', 'push', 'inbox'],
    // P50 fires it from `modules/group` to a discussion's followers, the actor excepted,
    // when somebody replies.
    variables: ['actorName', 'groupName', 'discussionTitle', 'discussionUrl'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * P83a fires it, so P83a writes its copy (`QA-1`, feature map §20 row 1's
   * "new-answer notifications").
   *
   * One trigger per recipient, because the sentence differs: the person who
   * asked is told their question was answered, and a follower is told a
   * question they follow was. `isAsker` is `'yes'` or `''`, for the built-in
   * `if` — the `reviews_content.comment` arrangement.
   *
   * `businessSlug` and `questionId` rather than a `qaUrl`: the deep link is a
   * **path** the template writes literally (`QA_DEEP_LINK_TEMPLATES.question`),
   * because `DeepLinkTemplateSchema` reads a variable holding a whole URL as no
   * link at all — PRD §12 q541.
   *
   * Not transactional: being told that somebody answered a question about a
   * restaurant is exactly the kind of message a person may mute.
   */
  define({
    key: 'reviews_content.qa_answer',
    category: 'reviews_content',
    description: 'A question you asked or follow was answered.',
    source: 'Feature map §32 (Reviews & content: "Q&A answer"); §20 row 1; PRD QA-1',
    channels: ['email', 'push', 'inbox'],
    variables: [
      'businessName',
      'businessSlug',
      'questionId',
      'questionExcerpt',
      'answerExcerpt',
      'isAsker',
    ],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'reviews_content.moderation_result',
    category: 'reviews_content',
    description: 'The outcome of a moderation decision on your content or report.',
    source: 'Feature map §32 (Reviews & content: "moderation result"); PRD TS-1',
    channels: ['email', 'inbox'],
    ...pending,
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Business — feature map §32 row 3. Copy belongs to P19, P44, P80, P81, P82.
 * ---------------------------------------------------------------------------
 */

const businessTemplates = [
  define({
    key: 'business.lead',
    category: 'business',
    description: 'A new Request a Quote lead reached the business.',
    source: 'Feature map §32 (Business: "lead"); PRD SVC-1',
    channels: ['email', 'push', 'inbox'],
    // P80: copy ships with the prompt that fires it.
    variables: [
      'businessName',
      'projectTitle',
      'locationLabel',
      'source',
      'leadUrl',
      'businessId',
      'leadId',
    ],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.quote_reply',
    category: 'business',
    description: 'A consumer replied to a quote.',
    source: 'Feature map §32 (Business: "quote reply"); PRD SVC-1',
    channels: ['email', 'push', 'inbox'],
    // P80: the consumer hired the business, or chose another (PRD §12 q529).
    variables: ['businessName', 'projectTitle', 'hired', 'leadUrl', 'businessId', 'leadId'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * P80 · `SVC-1`. The consumer's side of Request a Quote, and the rest of the
   * business side. Feature map §32 has no consumer family for a quote, so the
   * consumer's notice sits in the Business family it answers (PRD §12 q529).
   */
  define({
    key: 'business.quote_received',
    category: 'business',
    description: 'A business answered your Request a Quote project with a quote.',
    source:
      'Feature map §21 ("business responses, quote amount"), §32 (Business: "quote reply"); PRD SVC-1',
    channels: ['email', 'push', 'inbox'],
    variables: ['businessName', 'projectTitle', 'projectUrl', 'projectId'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.lead_update',
    category: 'business',
    description:
      'A consumer updated a project the business holds a lead on: a broadcast, a cancellation or a hire elsewhere.',
    source: 'Feature map §21 ("broadcast updates", "close/cancel"); PRD SVC-1',
    channels: ['email', 'push', 'inbox'],
    variables: ['businessName', 'projectTitle', 'update', 'leadUrl', 'businessId', 'leadId'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.appointment_requested',
    category: 'business',
    description: 'Somebody asked the business for an appointment.',
    source: 'Feature map §21 ("Appointment scheduling / booking"); PRD SVC-1',
    channels: ['email', 'push', 'inbox'],
    variables: ['businessName', 'startsAt', 'appointmentsUrl', 'businessId'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.appointment_update',
    category: 'business',
    description: 'An appointment was confirmed, declined, cancelled or completed.',
    source: 'Feature map §21 ("Appointment scheduling / booking"); PRD SVC-1',
    channels: ['email', 'push', 'inbox'],
    variables: ['businessName', 'startsAt', 'decision', 'appointmentUrl', 'appointmentPath'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.message',
    category: 'business',
    description: 'A new message in the business inbox.',
    source: 'Feature map §32 (Business: "message"); PRD INB-1',
    channels: ['email', 'push', 'inbox'],
    variables: ['businessId', 'conversationId'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * TASK-332 · `INB-2` (PRD §12 q1520, "go by inbox, email and push"). To the
   * customer, when a business's inbox automation writes a line into their
   * thread. No `inbox` channel: the line is already in the thread, and an
   * inbox item beside it would be the same news twice. No SMS (q1340). Sent
   * with `businessId`, `conversationId` and `line` (`instant`, `away` or
   * `follow_up`); never the words, for `business.message`'s reason.
   */
  define({
    key: 'business.automatic_reply',
    category: 'business',
    description:
      'A business’s inbox automation wrote an automatic reply, away message or follow-up into the customer’s thread.',
    source: 'PRD INB-2, §12 q1520; TASK-332',
    channels: ['email', 'push'],
    ...pending,
  }),
  /* TASK-309 · `BIZ-14`: what a business's own members hear, never the guest. */
  define({
    key: 'business.gift_purchased',
    category: 'business',
    description: 'Somebody bought one of the business’s products as a gift.',
    source: 'PRD HOME-5, BIZ-14 (§12 q1512)',
    channels: ['email', 'push', 'inbox'],
    variables: ['businessName', 'productName', 'businessId'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.guest_reservation',
    category: 'business',
    description:
      'A guest made, moved or cancelled a reservation, told to the members who run them.',
    source: 'PRD RST-1, BIZ-14 (§12 q1512)',
    channels: ['email', 'push', 'inbox'],
    variables: ['businessName', 'change', 'partySize', 'startsAt', 'businessId'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.guest_waitlist',
    category: 'business',
    description: 'A party joined the waitlist, told to the members who run it.',
    source: 'PRD RST-1, BIZ-14 (§12 q1512)',
    channels: ['push', 'inbox'],
    variables: ['businessName', 'partySize', 'businessId'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * P82 · `PAGE-1`. Feature map §25 row 2 asks a post to have "feed reach" and
   * an "email promotion", and §32's Business family is where a business's own
   * announcements live.
   *
   * **`channels` names `email` and the engine will not use it yet.** PRD §12
   * q247: the notification engine sends email and SMS only to addresses the
   * *trigger* supplies, and no port resolves an account's own address for
   * another module — so a `{ userId }` recipient gets push and inbox, and the
   * dispatcher writes a `no_address` refusal for the email. Catalogued anyway,
   * because the channel is what §25 asks for and the day q247 is answered this
   * template needs no deploy. The log says plainly that nothing was emailed.
   */
  define({
    key: 'business.post_published',
    category: 'business',
    description: 'A business somebody follows published a post.',
    source:
      'Feature map §32 (Business family), §25 row 2 ("feed reach, email promotion"); PRD PAGE-1',
    channels: ['email', 'push', 'inbox'],
    // P82: copy ships with the prompt that fires it. The deep link is built
    // from `businessSlug` and `postId` rather than from a variable holding a
    // whole URL — `DeepLinkTemplateSchema` reads one of those as no link at
    // all (PRD §12 q541), which is what put sixty-eight seeded rows in that
    // state. `BUSINESS_POST_DEEP_LINK_TEMPLATE` is the path they build.
    variables: ['businessName', 'title', 'kind', 'postId', 'businessSlug'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.reservation_confirmed',
    category: 'business',
    description: 'A reservation was confirmed.',
    source: 'Feature map §32 (Business: "reservation confirm"); PRD RST-1',
    channels: ['email', 'sms', 'push', 'inbox'],
    // P81: copy ships with the prompt that fires it.
    variables: ['businessName', 'startsAt', 'partySize', 'code', 'reservationId', 'reservationUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.reservation_reminder',
    category: 'business',
    description: 'A reservation is coming up.',
    source: 'Feature map §32 (Business: "reservation … reminder"); PRD RST-1',
    channels: ['email', 'sms', 'push'],
    // P81: copy ships with the prompt that fires it.
    variables: ['businessName', 'startsAt', 'partySize', 'code', 'reservationId', 'reservationUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.waitlist_ready',
    category: 'business',
    description: 'A remote-waitlist party has reached the front of the queue.',
    source: 'Feature map §32 (Business: "waitlist … ready"); PRD RST-1',
    channels: ['sms', 'push'],
    // P81: copy ships with the prompt that fires it.
    variables: ['businessName', 'partyId', 'statusUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.table_ready',
    category: 'business',
    description: 'A table is ready for a waiting party.',
    source: 'Feature map §32 (Business: "table ready"); PRD RST-1',
    channels: ['sms', 'push'],
    // P81: copy ships with the prompt that fires it.
    variables: ['businessName', 'claimMinutes', 'partyId', 'statusUrl'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * P81 · `RST-1`. The rest of a guest's reservation and waitlist updates
   * (feature map §22 "SMS updates", "cancel", "no-show timeout").
   */
  define({
    key: 'business.reservation_update',
    category: 'business',
    description:
      'A reservation was changed, cancelled or marked a no-show, by the guest, the venue or its hold running out.',
    source: 'Feature map §22 ("confirm/modify/cancel", "no-show tracking"), §32; PRD RST-1',
    channels: ['email', 'sms', 'push', 'inbox'],
    variables: ['businessName', 'startsAt', 'update', 'reservationId', 'reservationUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.waitlist_joined',
    category: 'business',
    description: 'A party joined a venue’s waitlist: its place in line and the quoted wait.',
    source: 'Feature map §22 ("join remotely", "AI estimated wait", "SMS updates"); PRD RST-1',
    channels: ['sms', 'push'],
    variables: ['businessName', 'partySize', 'position', 'waitMinutes', 'partyId', 'statusUrl'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * P97b · `RST-2`. The Guest Manager's two texts (feature map §22 row 3
   * "two-way texting", "to-go"). **SMS only**: each goes to the number a party
   * or an order gave, which is all texting is; a guest with an account already
   * hears about their booking through the P81 notices. `body` is what a host
   * typed, so the SMS renders it unescaped (`{{{body}}}`) — an SMS is not HTML,
   * and "Tom &amp; Jerry" is what escaping would send.
   */
  define({
    key: 'business.guest_text',
    category: 'business',
    description: 'A text the front of house typed to a party’s number, from the Guest Manager.',
    source: 'Feature map §22 row 3 ("two-way texting"); PRD RST-2',
    channels: ['sms'],
    variables: ['businessName', 'body'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.to_go_ready',
    category: 'business',
    description: 'A to-go order is ready for pickup.',
    source: 'Feature map §22 row 3 ("to-go"); PRD RST-2',
    channels: ['sms'],
    variables: ['businessName', 'guestName'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.receptionist_link',
    category: 'business',
    description:
      'A link the AI receptionist texted a caller during a call: an appointment page, a menu to order from.',
    source: 'Feature map §23 ("SMS appointment/takeout link"); PRD AIP-1',
    channels: ['sms'],
    variables: ['businessName', 'label', 'url'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.receptionist_message',
    category: 'business',
    description:
      'The AI receptionist took a message or qualified a lead, for the business to call back.',
    source: 'Feature map §23 ("message taking", "lead qualification"); PRD AIP-1',
    channels: ['email', 'push', 'inbox'],
    variables: ['businessName', 'businessId', 'callId', 'outcome', 'callerName'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * P101b · `ADS-3`. An organization's lead-routing rules picked this account
   * to handle a lead at one of its locations (ADR-142). Ids and a source word
   * only: the lead's contents stay on the listing's own screens.
   */
  define({
    key: 'business.lead_routed',
    category: 'business',
    description: "An organization's routing rules picked this account to handle a new lead.",
    source: 'Feature map §27 row 1 ("lead routing"); PRD ADS-3',
    channels: ['email', 'push', 'inbox'],
    variables: ['organizationName', 'businessName', 'businessId', 'source', 'ruleName'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.waitlist_update',
    category: 'business',
    description:
      'A waitlist party left the line without being seated: removed by the venue or timed out.',
    source: 'Feature map §22 ("no-show timeout", "SMS updates"); PRD RST-1',
    channels: ['sms', 'push'],
    variables: ['businessName', 'update', 'partyId', 'statusUrl'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * P85d · `REV-3`. The guest experience survey, feature map §16 row 8, whose
   * Consumer column is one word: "Answer".
   *
   * **SMS and email only.** The row names SMS delivery, and the link *is* the
   * credential — so there is no push or inbox copy, which would either have to
   * carry the token into an `inbox_items` row (the settlement copy's rule,
   * inverted) or deep-link to a signed-in page that does not exist, because the
   * person who ate the meal is often not the account that booked the table.
   */
  define({
    key: 'business.guest_survey',
    category: 'business',
    description: 'A guest is asked how their visit was, by the link they were texted.',
    source: 'Feature map §16 row 8 ("SMS delivery"), §32; PRD REV-3',
    channels: ['sms', 'email'],
    variables: ['businessName', 'visitedAt', 'surveyUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.ad_threshold',
    category: 'business',
    description: 'An ad campaign reached a budget or pacing threshold.',
    source: 'Feature map §32 (Business: "ad threshold"); PRD ADS-1',
    channels: ['email', 'inbox'],
    ...pending,
  }),
  define({
    key: 'business.approval',
    category: 'business',
    description:
      'A business claim, listing or submission was approved or rejected, or JEIGER asked for ' +
      'more information about it.',
    source: 'Feature map §32 (Business: "approval"); PRD BIZ-2; PRD §12 q1487 (TASK-267)',
    channels: ['email', 'inbox'],
    /*
     * TASK-267 (q1487): copy ships with the trigger, which had fired since P19
     * into an empty, disabled template — so no merchant was ever told. One of
     * `approved`, `rejected`, `needsInfo` is true; `isAdd` marks a new listing
     * (approval makes it live); `note` is the reviewer's words or empty;
     * `dashboardUrl` is the business dashboard (`notification.business_base_url`).
     */
    variables: [
      'businessName',
      'approved',
      'rejected',
      'needsInfo',
      'isAdd',
      'note',
      'dashboardUrl',
    ],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.submission_verify',
    category: 'business',
    description:
      'The single-use link that proves the submitter controls the contact address on an ' +
      'add-a-business or claim submission (feature map §8, "email verify").',
    source: 'Feature map §8 ("Add new business … email verify"); PRD BIZ-2; P19 prompt',
    // Email only, and that is the whole point of it: an inbox copy would prove
    // nothing about the address, which is the one thing this trigger exists to
    // establish.
    channels: ['email'],
    /*
     * Declared even though the copy is a placeholder: the variables are what
     * the *trigger* supplies, and the dispatcher refuses a render that is
     * missing one. So writing them now is what makes the copy an administrator
     * eventually writes checkable against the trigger that fires it.
     */
    variables: ['businessName', 'verifyUrl', 'expiresInHours'],
    /*
     * Not transactional, and it is the one template in this file where that
     * costs something. Only the Account family ignores a category preference
     * (`ADR-016`), so a submitter who has muted "business" email will not
     * receive this link; the refusal is a `notification_log` row, the
     * submission stays unverified, and the resend endpoint is how they recover.
     * Making a business-family template transactional would be a wider change
     * than P19 should make on its own — recorded as a PRD §12 open question.
     */
    transactional: false,
    /*
     * **Not a placeholder.** Every other non-Account key is catalogued and left
     * empty because the prompt that fires it has not been written yet; P19 is
     * that prompt for this one, so its copy ships beside the trigger. A
     * catalogued-but-empty template here would mean an add-a-business
     * submission that can never be verified and a `notification_log` row saying
     * so, which is a broken flow rather than a pending one.
     */
    placeholder: false,
  }),
  /*
   * P44 · `EVT-4`, `RST-4`, `INB-1`. Feature map §24: "Event venue requests &
   * theme-product requests land in same inbox". §32's Business row does not
   * list them by name; they are its "lead"/"message" examples specialised to
   * the two request kinds §24 routes, and they are separate keys because an
   * administrator writing "you have a new message" copy should not have to
   * make it also say "an organizer wants to hold an event with you". Copy ships
   * with the trigger (P44).
   */
  define({
    key: 'business.venue_request',
    category: 'business',
    description: 'An organizer asked to hold an event at the venue (a Venue request thread).',
    source:
      'PDD §8.5; feature map §24 ("Event venue requests … land in same inbox"); PRD EVT-4, RST-4',
    channels: ['email', 'push', 'inbox'],
    variables: [
      'businessName',
      'eventTitle',
      'slotStart',
      'partySize',
      'inboxUrl',
      'businessId',
      'conversationId',
    ],
    transactional: false,
    placeholder: false,
  }),
  /*
   * TASK-282 (`EVT-26`; PRD §12 q1494): an organizer sent proof of a QR payment
   * to the venue; the team checks its own wallet or bank history and answers.
   * Copy ships with it (`venue-manual-payment-copy.ts`).
   */
  define({
    key: 'business.venue_payment_proof',
    category: 'business',
    description: 'An organizer paid the venue by QR and sent the proof; confirm it was received.',
    source: 'PRD EVT-26; PRD §12 q1494',
    channels: ['email', 'push', 'inbox'],
    variables: [
      'businessId',
      'bookingId',
      'businessName',
      'eventTitle',
      'slotStart',
      'amount',
      'reference',
      'confirmBy',
    ],
    transactional: false,
    placeholder: false,
  }),
  /*
   * TASK-295 (`BIZ-12` D; PDD §8.15 D, PRD §12 q1500): a permit's review and its
   * expiry, told to the business's owner and to whoever filed it. Catalogued
   * with no copy yet — seeded off and empty, the copy written through
   * `/admin/notifications/templates`.
   */
  define({
    key: 'business.permit_approved',
    category: 'business',
    description: 'An administrator approved a permit the business filed (FDA, DTI, NTC…).',
    source: 'PDD §8.15 D; PRD BIZ-12, §12 q1500',
    channels: ['email', 'push', 'inbox'],
    ...pending,
  }),
  define({
    key: 'business.permit_rejected',
    category: 'business',
    description: 'An administrator rejected a permit the business filed, with the reason.',
    source: 'PDD §8.15 D; PRD BIZ-12, §12 q1500',
    channels: ['email', 'push', 'inbox'],
    ...pending,
  }),
  define({
    key: 'business.permit_expiring',
    category: 'business',
    description: 'An approved permit expires soon (`product.permit_expiry_notice_days`).',
    source: 'PDD §8.15 D; PRD BIZ-12, §12 q1500',
    channels: ['email', 'push', 'inbox'],
    ...pending,
  }),
  define({
    key: 'business.permit_expired',
    category: 'business',
    description: 'A permit expired and the products that need it went back to draft.',
    source: 'PDD §8.15 D ("tells the business"); PRD BIZ-12, §12 q1500',
    channels: ['email', 'push', 'inbox'],
    ...pending,
  }),
  define({
    key: 'business.license_expiring',
    category: 'business',
    description:
      'An approved licence expires soon (`verification.license_expiry_notice_days`), so its Verified License badge will go unless a new one is approved.',
    source: 'PRD PAGE-2, VER-2; TASK-327',
    channels: ['email', 'push', 'inbox'],
    ...pending,
  }),
  define({
    key: 'business.license_expired',
    category: 'business',
    description:
      'A licence expired with no newer approval, and the listing lost its Verified License badge.',
    source: 'PRD PAGE-2, VER-2; TASK-327',
    channels: ['email', 'push', 'inbox'],
    ...pending,
  }),
  /*
   * TASK-247c (`TRN-6`, `RST-7`; PRD §12 q1417): a tournament asked the venue to
   * keep a round's tee times or lanes (a Tournament request thread), fired by
   * `modules/restaurant`; copy ships with it (`tournament-hold-copy.ts`).
   */
  define({
    key: 'business.tournament_hold_request',
    category: 'business',
    description: 'A tournament asked the venue to keep a round’s tee times or lanes.',
    source: 'PRD TRN-6, RST-7; PRD §12 q1412, q1417',
    channels: ['email', 'push', 'inbox'],
    variables: ['businessId', 'businessName', 'holdLabel', 'startsAt', 'endsAt', 'conversationId'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.theme_product_used',
    category: 'business',
    description: 'An event uses one of the business’s products as its theme.',
    source:
      'Feature map §11 ("Business sees product used as theme"), §24 ("theme-product requests"); PRD EVT-5, INB-1',
    channels: ['email', 'inbox'],
    variables: [
      'businessName',
      'eventTitle',
      'productNames',
      'inboxUrl',
      'businessId',
      'conversationId',
    ],
    transactional: false,
    placeholder: false,
  }),
  /*
   * P79 · `ADS-1`, `ADS-2`. Feature map §26 "moderation" and "billing": the
   * member who submitted a campaign or bought a promotion hears the review's
   * outcome, and the business's billing member hears that a day of spend could
   * not be charged (campaigns stop serving until it is). Copy ships with the
   * trigger. The payment notice is not transactional in the `account` sense —
   * it is about a business's bill, not the person's account — so it stays in
   * the Business family, where a preference could mute it; the dashboard's
   * `past_due` banner is what cannot be muted.
   */
  define({
    key: 'business.ad_reviewed',
    category: 'business',
    description: 'A campaign or promotion was approved, or rejected with a reason.',
    source: 'Feature map §26 ("moderation", "Promotion products, approval"); PRD ADS-1, ADS-2',
    channels: ['email', 'push', 'inbox'],
    variables: ['businessName', 'campaignName', 'approved', 'note', 'campaignUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.ad_payment_failed',
    category: 'business',
    description:
      'A day of advertising spend could not be charged; campaigns are paused until it is paid.',
    source: 'Feature map §26 ("billing"); PRD ADS-1; PDD §13',
    channels: ['email', 'push', 'inbox'],
    variables: ['businessName', 'amount', 'billingUrl'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * q1012 · `ADS-3`. A co-brand partner's marketing team is told an
   * organization asks to put the listing's name in its advertisement. No deep
   * link, for q834's reason: the queue is on the business dashboard's origin.
   */
  define({
    key: 'business.co_brand_requested',
    category: 'business',
    description:
      'An organization asks to name this listing in a co-branded advertisement; it waits for the listing’s approval.',
    source: 'Feature map §26 row 4 ("co-branded"); PRD ADS-3; PRD §12 q998, q1012',
    channels: ['email', 'push', 'inbox'],
    variables: ['organizationName', 'businessName', 'headline'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * P91b · `MON-3`. The public API's two notices to a business's billing member.
   * No deep link: the developer portal's screens are TASK-093's, and a link to a
   * path that answers nothing is q541's silent dead end.
   */
  define({
    key: 'business.api_payment_failed',
    category: 'business',
    description:
      'A month of public API use could not be charged; the application’s calls are refused until it is paid.',
    source: 'Feature map §39 ("invoicing"); PRD MON-3; TASK-091b',
    channels: ['email', 'push', 'inbox'],
    variables: ['businessName', 'applicationName', 'month', 'amount'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.partner_payment_failed',
    category: 'business',
    description:
      'A Certified Partner Program statement could not be charged; the badge and new referrals stop until it is paid.',
    source: 'Feature map §39 ("pay monthly membership"); PRD MON-3; TASK-106b',
    channels: ['email', 'push', 'inbox'],
    variables: ['businessName', 'programName', 'month', 'amount'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'business.api_usage_alert',
    category: 'business',
    description: 'An API application has used a set share of its tier’s included calls this month.',
    source: 'Feature map §39 ("usage dashboards"); PRD MON-3; TASK-091b ("usage alerts")',
    channels: ['email', 'push', 'inbox'],
    variables: ['businessName', 'applicationName', 'month', 'percent', 'calls', 'includedCalls'],
    transactional: false,
    placeholder: false,
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Events — feature map §32 row 4. Copy belongs to P43, P48, P49, P86, P88.
 * ---------------------------------------------------------------------------
 */

const eventTemplates = [
  define({
    key: 'events.new_event',
    category: 'events',
    description: 'A group you belong to published a new event.',
    source: 'Feature map §32 (Events: "new event"); PRD EVT-1',
    channels: ['email', 'push', 'inbox'],
    // P43 fires it: publishing a group event with `announce: true` (feature map
    // §11, "publish announcement"). Copy ships with the trigger, as P42's two
    // join templates did.
    variables: ['groupName', 'eventTitle', 'startsAt', 'eventUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.updated',
    category: 'events',
    description: 'An event you are attending changed.',
    source: 'Feature map §32 (Events: "update"); PRD EVT-2',
    channels: ['email', 'push', 'inbox'],
    // P48 fires it to Yes and Maybe attendees on `event.updated` (details or schedule).
    variables: ['eventTitle', 'startsAt', 'eventUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.cancelled',
    category: 'events',
    description: 'An event you are attending was cancelled.',
    source: 'Feature map §32 (Events: "cancel"); PRD EVT-2',
    channels: ['email', 'sms', 'push', 'inbox'],
    // P48 fires it to Yes and Maybe attendees on `event.cancelled`.
    variables: ['eventTitle', 'startsAt', 'reason', 'eventUrl'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * TASK-171 · `EVT-14`. A co-host invitation and its answer, and a cancel by
   * a co-host, which the creator hears about (PRD EVT-14: "a cancel notifies
   * the creator").
   */
  define({
    key: 'events.cohost_invited',
    category: 'events',
    description: 'Somebody asked you to co-host their event.',
    source: 'PRD EVT-14; PDD §8.13',
    channels: ['email', 'push', 'inbox'],
    variables: ['eventId', 'eventTitle', 'invitedByName'],
    transactional: false,
    placeholder: false,
  }),
  /**
   * TASK-174 · `NOT-3` (PRD §12 q1277): a host invited somebody to a Meetup by
   * email. `inviteUrl` is that guest's own link (`/events/<id>/rsvp?t=…`) and
   * is never a deep link — it carries their token. Email only until SMS exists
   * (TASK-111). Not transactional: the guest may unsubscribe.
   */
  define({
    key: 'events.meetup_invitation',
    category: 'events',
    description: 'A host invited you to their Meetup.',
    source: 'PRD NOT-3; PRD §12 q1277',
    channels: ['email'],
    variables: ['eventId', 'eventTitle', 'hostName', 'startsAt', 'inviteUrl'],
    transactional: false,
    placeholder: false,
  }),
  /**
   * TASK-174 · `NOT-4` (q1280): a Meetup reminder, before the start. `eventUrl`
   * is an emailed guest's own link, or the event page for an account holder;
   * one copy serves Going, Maybe and unanswered guests alike.
   */
  /**
   * TASK-174 · `NOT-4` (q1281): an organizer broadcast to somebody with no
   * account — a Meetup's emailed guest. Email only; `link` is the bare event
   * page, never a token. Not transactional: they may unsubscribe.
   */
  define({
    key: 'events.broadcast_contact',
    category: 'events',
    description: 'A message from the hosts of an event you were invited to.',
    source: 'PRD NOT-4; PRD §12 q1281',
    channels: ['email'],
    variables: ['senderName', 'subjectName', 'title', 'body', 'link'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.meetup_reminder',
    category: 'events',
    description: 'A Meetup you were invited to is coming up.',
    source: 'PRD NOT-4; PRD §12 q1280',
    channels: ['email', 'push', 'inbox'],
    variables: ['eventId', 'eventTitle', 'startsAt', 'eventUrl'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * TASK-244i · `TRN-9` (PRD §12 q1368): a tournament's player and organizer
   * notices, fired by `modules/tournament` after the commit with an
   * idempotency key per entry, member, tournament or bill. `tournamentUrl` is
   * the public page; the emailed partner invitation alone carries a token, in
   * `inviteUrl` (`/tournaments/<id>/join?t=…`), and is never a deep link.
   */
  define({
    key: 'events.tournament_entry_confirmed',
    category: 'events',
    description: 'Your tournament entry is confirmed.',
    source: 'PRD TRN-4, TRN-9; PRD §12 q1368',
    channels: ['email', 'push', 'inbox'],
    variables: ['tournamentId', 'tournamentTitle', 'divisionName', 'tournamentUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.tournament_partner_invited',
    category: 'events',
    description: 'Somebody named you as their doubles partner in a tournament.',
    source: 'PRD TRN-4, TRN-9; PRD §12 q1368',
    channels: ['email', 'push', 'inbox'],
    variables: [
      'tournamentId',
      'tournamentTitle',
      'divisionName',
      'captainName',
      'expiresAt',
      'tournamentUrl',
    ],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.tournament_partner_invited_email',
    category: 'events',
    description: 'Somebody invited you by email to be their doubles partner in a tournament.',
    source: 'PRD TRN-4, TRN-9; PRD §12 q1366, q1368',
    channels: ['email'],
    variables: ['tournamentTitle', 'divisionName', 'captainName', 'expiresAt', 'inviteUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.tournament_waitlist_offer',
    category: 'events',
    description: 'A place opened in a tournament division you are waitlisted for.',
    source: 'PRD TRN-4, TRN-9; PRD §12 q1368',
    channels: ['email', 'push', 'inbox'],
    variables: ['tournamentId', 'tournamentTitle', 'divisionName', 'expiresAt', 'tournamentUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.tournament_payment_due',
    category: 'events',
    description: 'Your tournament place is held until you pay the entry fee.',
    source: 'PRD TRN-5, TRN-9; PRD §12 q1368',
    channels: ['email', 'push', 'inbox'],
    variables: [
      'tournamentId',
      'tournamentTitle',
      'divisionName',
      'amount',
      'dueAt',
      'tournamentUrl',
    ],
    transactional: false,
    placeholder: false,
  }),
  /*
   * TASK-247c (`TRN-6`, `RST-7`; PRD §12 q1417): the venue accepted or declined a
   * tournament's request to keep a round, told to whoever asked; fired by
   * `modules/restaurant`, copy in `tournament-hold-copy.ts`.
   */
  define({
    key: 'events.tournament_venue_hold_decision',
    category: 'events',
    description: 'The venue accepted or declined your tournament’s request to keep a round.',
    source: 'PRD TRN-6, RST-7; PRD §12 q1412, q1417',
    channels: ['email', 'push', 'inbox'],
    variables: ['tournamentId', 'holdLabel', 'venueName', 'decision', 'detail'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.tournament_draw_published',
    category: 'events',
    description: 'The draw of a tournament you entered is published.',
    source: 'PRD TRN-3, TRN-9; PRD §12 q1368',
    channels: ['email', 'push', 'inbox'],
    variables: ['tournamentId', 'tournamentTitle', 'tournamentUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.tournament_cancelled',
    category: 'events',
    description: 'A tournament you entered was cancelled.',
    source: 'PRD TRN-5, TRN-9; PRD §12 q1368',
    channels: ['email', 'push', 'inbox'],
    variables: ['tournamentId', 'tournamentTitle', 'reason', 'refundNote', 'tournamentUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.tournament_fee_bill_failed',
    category: 'events',
    description: 'Your tournament fee bill could not be charged and is past due.',
    source: 'PRD TRN-5, TRN-9; PRD §12 q1363, q1368',
    channels: ['email', 'push', 'inbox'],
    variables: ['tournamentId', 'tournamentTitle', 'amount', 'billsUrl'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * TASK-244d · `TRN-6`, `TRN-7`: a match's notices, fired by
   * `modules/tournament` after the commit — the other side asked to confirm a
   * reported score, the director told a result needs a ruling, both sides told
   * a result is final, the players told their court and time, and called to it.
   * Each is keyed on the result row or the schedule version it is about.
   */
  define({
    key: 'events.tournament_result_to_confirm',
    category: 'events',
    description: 'Your opponent reported a match score; confirm or dispute it.',
    source: 'PRD TRN-7, TRN-9; PRD §12 q1370',
    channels: ['email', 'push', 'inbox'],
    variables: [
      'tournamentId',
      'tournamentTitle',
      'divisionName',
      'matchLabel',
      'score',
      'confirmBy',
      'tournamentUrl',
    ],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.tournament_result_disputed',
    category: 'events',
    description: 'A match result in your tournament needs a director’s ruling.',
    source: 'PRD TRN-7, TRN-9; PRD §12 q1370',
    channels: ['email', 'push', 'inbox'],
    variables: [
      'tournamentId',
      'tournamentTitle',
      'divisionName',
      'matchLabel',
      'reason',
      'tournamentUrl',
    ],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.tournament_result_final',
    category: 'events',
    description: 'A match result of yours is final.',
    source: 'PRD TRN-7, TRN-9; PRD §12 q1370',
    channels: ['email', 'push', 'inbox'],
    variables: [
      'tournamentId',
      'tournamentTitle',
      'divisionName',
      'matchLabel',
      'score',
      'how',
      'tournamentUrl',
    ],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.tournament_match_scheduled',
    category: 'events',
    description: 'Your tournament match has a court and a time, or they changed.',
    source: 'PRD TRN-6, TRN-9; PRD §12 q1370',
    channels: ['email', 'push', 'inbox'],
    variables: [
      'tournamentId',
      'tournamentTitle',
      'divisionName',
      'matchLabel',
      'courtLabel',
      'scheduledAt',
      'tournamentUrl',
    ],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.tournament_match_called',
    category: 'events',
    description: 'Your tournament match is called to its court.',
    source: 'PRD TRN-6, TRN-9; PRD §12 q1370',
    channels: ['push', 'inbox'],
    variables: ['tournamentId', 'tournamentTitle', 'matchLabel', 'courtLabel', 'tournamentUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.cohost_answered',
    category: 'events',
    description: 'Somebody you asked to co-host accepted or declined.',
    source: 'PRD EVT-14; PDD §8.13',
    channels: ['push', 'inbox'],
    variables: ['eventId', 'eventTitle', 'cohostName', 'answer'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.cancelled_by_cohost',
    category: 'events',
    description: 'A co-host cancelled your event.',
    source: 'PRD EVT-14 ("a cancel notifies the creator"); PDD §8.13',
    channels: ['email', 'push', 'inbox'],
    variables: ['eventId', 'eventTitle', 'cohostName', 'reason'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.reminder',
    category: 'events',
    description: 'An event you are attending starts soon.',
    source: 'Feature map §32 (Events: "reminder"); PRD RSVP-1',
    channels: ['email', 'push'],
    // P48 fires it at each `rsvp.reminder_offsets_minutes` offset.
    variables: ['eventTitle', 'startsAt', 'eventUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.rsvp_confirmed',
    category: 'events',
    description: 'Your RSVP was recorded.',
    source: 'Feature map §32 (Events: "RSVP confirm", "event RSVP"); PRD RSVP-1',
    channels: ['email', 'inbox'],
    // P48 fires it when an RSVP is recorded, by the attendee or an organizer.
    variables: ['eventTitle', 'startsAt', 'response', 'guests', 'eventUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.waitlist_promoted',
    category: 'events',
    description: 'A waitlisted RSVP was promoted to a place.',
    source: 'Feature map §32 (Events: "waitlist promotion"); PRD RSVP-2',
    channels: ['email', 'push', 'inbox'],
    /*
     * P86a fires it when a freed place is offered. `claimWindowMinutes` sits
     * beside `claimBy` because the engine does not know the recipient's time
     * zone — the P60 rule that copy says minutes, never a clock time.
     */
    variables: ['eventId', 'eventTitle', 'startsAt', 'claimBy', 'claimWindowMinutes'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * P86a · `RSVP-2`. Its twin, and the one feature map §32 does not name.
   *
   * An offer whose window lapses **takes the person's held place back and gives
   * it to somebody else** — a state change they did not cause and cannot see
   * coming, which is exactly what `business.waitlist_update` exists for on the
   * restaurant's line (P81). Joining, by contrast, is a synchronous act with a
   * response body, so there is no `events.waitlist_joined`: the position is in
   * the answer, and a message about it would be a message nobody needs.
   */
  define({
    key: 'events.waitlist_expired',
    category: 'events',
    description: 'A waitlist offer was not claimed in time and the place went back to the queue.',
    source: 'Feature map §14 row 2 ("claim window", "templates"); PRD RSVP-2',
    channels: ['email', 'push', 'inbox'],
    variables: ['eventId', 'eventTitle', 'startsAt'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * P86b · `RSVP-4`. Three, and each is about money rather than about an event.
   *
   * They are **not** `transactional`: only the Account family is (the rule this
   * file's header states), and somebody who has switched event mail off has
   * said so about their own purchases too. What that costs is a receipt nobody
   * reads; the order is always on `/me/tickets`, which is where a person looks.
   */
  define({
    key: 'events.ticket_purchased',
    category: 'events',
    description: 'A ticket order was paid for.',
    source: 'Feature map §14 row 5 ("Stripe checkout"), §32 (Events); PRD RSVP-4',
    channels: ['email', 'push', 'inbox'],
    // No code and no link carrying one: the QR is P86a's rotating credential,
    // minted on `/me/tickets` when the person asks for it (ADR-103 §6).
    variables: ['eventId', 'eventTitle', 'startsAt', 'quantity', 'total', 'eventUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.ticket_refunded',
    category: 'events',
    description: 'A ticket order was refunded and its places released.',
    source: 'Feature map §14 row 5 ("refunds"); PRD RSVP-4',
    channels: ['email', 'push', 'inbox'],
    variables: ['eventId', 'eventTitle', 'startsAt', 'amount', 'reason'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.ticket_payout_sent',
    category: 'events',
    description: 'Ticket takings were transferred to an organizer.',
    source: 'Feature map §14 row 5 ("payouts"), §28 row 4; PRD RSVP-4',
    channels: ['email', 'inbox'],
    variables: ['eventId', 'eventTitle', 'amount', 'moneyUrl'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * P103a · `RSVP-5`. Membership dues — six to the member, one to the organizer.
   * Filed under Events beside P42's join notices, because a group's messages
   * are that category's. Not `transactional`, for the ticket notices' reason:
   * the member's dues are always on the group page, which is where a person
   * looks. The deep link is the group's page (`DUES_DEEP_LINK_TEMPLATE`).
   */
  define({
    key: 'events.dues_renewal_upcoming',
    category: 'events',
    description: 'A member’s dues are about to renew on their saved card.',
    source: 'Feature map §14 row 7 ("renewals", "reminders"); PRD RSVP-5',
    channels: ['email', 'push', 'inbox'],
    variables: ['groupName', 'groupSlug', 'amount', 'dueAt'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.dues_paid',
    category: 'events',
    description: 'A member’s dues payment went through.',
    source: 'Feature map §14 row 7 ("Pay"); PRD RSVP-5',
    channels: ['email', 'inbox'],
    variables: ['groupName', 'groupSlug', 'amount', 'paidThrough'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.dues_payment_failed',
    category: 'events',
    description: 'A dues renewal was declined and will be tried again.',
    source: 'Feature map §14 row 7 ("failed payments"); PRD RSVP-5',
    channels: ['email', 'push', 'inbox'],
    variables: ['groupName', 'groupSlug', 'amount', 'nextRetryAt'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.dues_lapsed',
    category: 'events',
    description: 'Every retry of a dues renewal failed and the period is unpaid.',
    source: 'Feature map §14 row 7 ("paid/unpaid", "failed payments"); PRD RSVP-5',
    channels: ['email', 'push', 'inbox'],
    variables: ['groupName', 'groupSlug', 'amount'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.dues_waived',
    category: 'events',
    description: 'An organizer waived a member’s dues for a period.',
    source: 'Feature map §14 row 7 ("waive"); PRD RSVP-5',
    channels: ['email', 'inbox'],
    variables: ['groupName', 'groupSlug', 'paidThrough'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.dues_refunded',
    category: 'events',
    description: 'A dues payment was refunded.',
    source: 'Feature map §14 row 7 ("refund"); PRD RSVP-5',
    channels: ['email', 'push', 'inbox'],
    variables: ['groupName', 'groupSlug', 'amount'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.dues_payout_sent',
    category: 'events',
    description: 'A dues payment was transferred to the group’s organizer.',
    source: 'Feature map §14 row 7, §28 row 4 ("payouts"); PRD RSVP-5',
    channels: ['email', 'inbox'],
    variables: ['groupName', 'groupSlug', 'amount'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * P103b · `RSVP-5`. Fundraising — three to the donor or pledger, one to the
   * organizer. Filed under Events beside the dues notices; the deep link is the
   * event's page (`EVENT_DEEP_LINK_TEMPLATE`), where the totals bar is.
   */
  define({
    key: 'events.donation_received',
    category: 'events',
    description: 'A donation to a fundraising campaign went through — the donor’s receipt.',
    source: 'Feature map §14 row 6 ("Donate"); PRD RSVP-5',
    channels: ['email', 'inbox'],
    variables: ['eventId', 'eventTitle', 'amount'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.donation_refunded',
    category: 'events',
    description: 'A donation was refunded.',
    source: 'Feature map §14 row 6, §28 row 4 ("refunds"); PRD RSVP-5',
    channels: ['email', 'push', 'inbox'],
    variables: ['eventId', 'eventTitle', 'amount'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.pledge_reminder',
    category: 'events',
    description: 'A campaign a person pledged to is about to close and the pledge is still open.',
    source: 'Feature map §14 row 6 ("pledges"); PRD RSVP-5 ("reminders")',
    channels: ['email', 'push', 'inbox'],
    variables: ['eventId', 'eventTitle', 'amount', 'deadline'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.fundraising_payout_sent',
    category: 'events',
    description: 'A campaign’s gifts were transferred to the organizer.',
    source: 'Feature map §14 row 6, §28 row 4 ("payouts"); PRD RSVP-5',
    channels: ['email', 'inbox'],
    variables: ['eventId', 'eventTitle', 'amount'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * The two Events keys P42 fires, and therefore the two that ship with copy.
   *
   * The rule this file states in its header cuts both ways: a template is
   * seeded empty and disabled *because the prompt that would send it does not
   * exist yet*, and these two now do. `GroupMembershipService` requests and
   * approves against them, so leaving them as placeholders would mean an
   * organizer who never learns somebody is waiting and a member who never
   * learns they were let in — a broken flow rather than a pending one.
   *
   * Neither is `transactional`. Only the Account family ignores a category
   * preference (ADR-016), and being told that somebody wants to join a group
   * you run is exactly the kind of message a person is entitled to mute.
   */
  define({
    key: 'events.join_request',
    category: 'events',
    description: 'Someone asked to join your group or event.',
    source: 'Feature map §32 (Events: "join request"); PRD GRP-2',
    channels: ['email', 'push', 'inbox'],
    variables: ['groupName', 'requesterName', 'groupUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.join_approved',
    category: 'events',
    description: 'Your request to join was approved.',
    source: 'Feature map §32 (Events: "join … approval"); PRD GRP-2',
    channels: ['email', 'push', 'inbox'],
    variables: ['groupName', 'groupUrl'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.organizer_broadcast',
    category: 'events',
    description:
      'An organizer message to members, attendees or a segment. The audience is resolved by the ' +
      'broadcast, not by this template (P88).',
    source: 'Feature map §32 (Events: "organizer broadcast"; Organizer broadcasts row); PRD SOC-4',
    channels: ['email', 'push', 'inbox'],
    // P88a · fired once per page of recipients by `BroadcastFanout`. `body` is
    // the organizer's own words; `broadcastId` builds the deep link.
    variables: ['senderName', 'subjectName', 'title', 'body', 'broadcastId'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.saved_event_updated',
    category: 'events',
    description: 'An event you saved changed.',
    source: 'Feature map §32 (Events: "saved-event update"); PRD EVT-9',
    channels: ['push', 'inbox'],
    // P49 fires it to people who saved an event and are not attending it, when it
    // is changed (`details`, `schedule`) or cancelled; `cancelled` is `'yes'` or `''`.
    variables: ['eventTitle', 'startsAt', 'eventUrl', 'cancelled'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * TASK-243n (`RST-6`; PRD §12 q1462): lanes came free and are held for the
   * organizer at the head of a venue waitlist for a short claim window; told
   * once per offer. Fired by `modules/restaurant`; copy in `venue-waitlist-copy.ts`.
   */
  /*
   * TASK-282 (`EVT-26`): the venue answered the organizer's proof (received or
   * not), or nobody answered before the deadline (`lapsed`).
   */
  define({
    key: 'events.venue_payment_decision',
    category: 'events',
    description:
      'The venue confirmed your QR payment, said it was not received, or did not answer in time.',
    source: 'PRD EVT-26; PRD §12 q1494',
    channels: ['email', 'push', 'inbox'],
    variables: ['eventId', 'eventTitle', 'venueName', 'received', 'lapsed', 'reference', 'amount'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'events.venue_waitlist_offer',
    category: 'events',
    description: 'Lanes came free for your event and are held for you for a short while.',
    source: 'PRD RST-6; PRD §12 q1460, q1462',
    channels: ['email', 'push', 'inbox'],
    variables: [
      'eventId',
      'eventTitle',
      'venueName',
      'slotStart',
      'claimMinutes',
      'offerExpiresAt',
    ],
    transactional: false,
    placeholder: false,
  }),
  /*
   * P44 · PDD §8.5, "organizer notified on decision". Feature map §32's Events
   * row has "update"; this is the update whose author is the venue, and it is
   * its own key because the copy has to say *who* answered and what they
   * answered — accepted, declined, or a different time.
   */
  define({
    key: 'events.venue_booking_decision',
    category: 'events',
    description: 'The venue accepted, declined or proposed another time for your event.',
    source: 'PDD §8.5; PRD EVT-4 ("business … confirms availability"), RST-4 ("accepts/declines")',
    channels: ['email', 'push', 'inbox'],
    variables: ['venueName', 'eventTitle', 'decision', 'detail', 'eventUrl'],
    transactional: false,
    placeholder: false,
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Dating — feature map §32 row 5. Copy belongs to P66–P68, P71.
 * ---------------------------------------------------------------------------
 */

const datingTemplates = [
  define({
    key: 'dating.new_match',
    category: 'dating',
    description: 'You and someone else liked each other.',
    source: 'Feature map §32 (Dating: "new match"); PRD DATE-4',
    channels: ['push', 'inbox'],
    /*
     * P67. One trigger per recipient, because the sentence differs by seat:
     * `youMoveFirst` is whether this recipient must write first, and
     * `hoursLeft` the window in hours — never a clock time, the engine does
     * not know the recipient's zone (P60). Ids only; the other person's name
     * is rendered by the client from the match it reads.
     */
    variables: ['matchId', 'conversationId', 'hoursLeft', 'youMoveFirst'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'dating.message',
    category: 'dating',
    description: 'A new message from a match.',
    source: 'Feature map §32 (Dating: "message"); PRD DATE-4',
    channels: ['push', 'inbox'],
    // P67. The id, never the text: a notification job is persisted in Redis
    // and logged in Cassandra, and neither is a place for private correspondence.
    variables: ['conversationId'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'dating.new_like',
    category: 'dating',
    description: 'Someone liked your profile.',
    source: 'Feature map §32 (Dating: "new like"); PRD DATE-3',
    channels: ['push', 'inbox'],
    ...pending,
  }),
  define({
    key: 'dating.match_expiring',
    category: 'dating',
    description: 'A match is about to expire under the first-move rule.',
    source: 'Feature map §32 (Dating: "expiring match"); PRD DATE-4',
    channels: ['push', 'inbox'],
    // P67. Sent `match.expiring_notice_hours` before the deadline, per recipient.
    variables: ['matchId', 'conversationId', 'hoursLeft', 'youMoveFirst'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'dating.profile_activity',
    category: 'dating',
    description: 'A weekly digest of activity on your profile.',
    source: 'Feature map §32 (Dating: "profile activity")',
    channels: ['email', 'push'],
    ...pending,
  }),
  define({
    key: 'dating.superswipe_received',
    category: 'dating',
    description: 'Someone sent you a SuperSwipe.',
    source: 'Feature map §32 (Dating: "SuperSwipe received"); PRD DATE-5',
    channels: ['push', 'inbox'],
    // P68. To the target, after the SuperSwipe commits. No sender id: who sent
    // it is exactly what Liked You's full view sells, so the notice says that
    // somebody did and deep-links to the grid (PRD §12 q396). `signal` is the
    // literal `superswipe`, so the one payload a later Note notice would need
    // is already the shape this one has.
    variables: ['signal'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * P69 · `DATE-6`. Share Date, to a trusted contact the dater named — an
   * address or a number, never an account, so email and SMS only. The first
   * carries `shareUrl`, the link itself, built by the API from the configured
   * origin and a minted token (emitted raw, `{{{shareUrl}}}`, for the reason
   * `new.event_invitation` records). The second tells the same contact the
   * date changed and carries **no** link: only the token's hash is stored, so
   * the link cannot be sent again, and the page it points at is live anyway.
   * `changeText` is a sentence the trigger composes (the q245 arrangement).
   */
  define({
    key: 'dating.share_date',
    category: 'dating',
    description: 'A dater shared the time and place of a confirmed date with you.',
    source:
      'Feature map §15 (Share Date: "send time/location/match to trusted contact"); PRD DATE-6',
    channels: ['email', 'sms'],
    variables: ['sharerName', 'shareUrl', 'expiresAt'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'dating.share_date_updated',
    category: 'dating',
    description: 'A date somebody shared with you changed or was cancelled.',
    source: 'Feature map §15 (Share Date: "updatable link"); PRD DATE-6',
    channels: ['email', 'sms'],
    variables: ['sharerName', 'changeText'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * P70 · `VER-1`. Feature map §30's verification rows are Bumble-sourced and
   * the badges they earn are read by the dating surfaces, so the family is
   * `dating` — the preference a person uses to mute dating notices mutes these
   * too, and the status is always on `/me/verification` (PRD §12 q413). Push
   * and inbox only: `{ userId }` recipients cannot be resolved to an address
   * until q247 is answered.
   */
  define({
    key: 'dating.verification_approved',
    category: 'dating',
    description: 'Your photo or ID verification was approved and the badge is on your profile.',
    source: 'Feature map §30 ("badge", "ID badge"); PRD VER-1 — PRD §12 q413',
    channels: ['push', 'inbox'],
    // `kindLabel`: "photo" or "ID", composed by the service so copy never
    // branches on a key.
    variables: ['kindLabel'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'dating.verification_rejected',
    category: 'dating',
    description: 'Your photo or ID verification was not approved, and whether you can try again.',
    source: 'Feature map §30 ("retries, rejection"); PRD VER-1 — PRD §12 q413',
    channels: ['push', 'inbox'],
    // `reasonText` is the sentence for the closed rejection code; `retryText`
    // says whether and when another attempt is possible.
    variables: ['kindLabel', 'reasonText', 'retryText'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'dating.reverify_required',
    category: 'dating',
    description: 'Please verify again: a verification badge was taken off pending a new check.',
    source: 'Feature map §30 ("risk-triggered"); PRD VER-1 — PRD §12 q413',
    channels: ['push', 'inbox'],
    variables: ['kindLabel'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'dating.verification_request',
    category: 'dating',
    description: 'A match asked you to verify your photos.',
    source: 'Feature map §30 ("ask match to verify"); PRD VER-1 — PRD §12 q413',
    channels: ['push', 'inbox'],
    // `requesterName` is the match's display name; the notice deep-links to
    // `/me/verification`, never to anything that names the match's details.
    variables: ['requesterName'],
    transactional: false,
    placeholder: false,
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * New — PDD §12's new trigger family. Copy belongs to P46, P47, P60, P61, P76.
 * ---------------------------------------------------------------------------
 */

const newFamilyTemplates = [
  /*
   * P46 · `CS-4`, `CS-5`. The invitation goes to a participant who may have no
   * account, so email and SMS carry `inviteUrl` — the single-use link, built by
   * the API from the configured origin, a uuid and a base64url token, nothing a
   * person typed — while push and inbox deep-link to the in-app form, which
   * needs no token. `rows` is the apportionment table and `products` the Date
   * Event's theme with public image URLs; both are arrays the email walks with
   * `{{#each}}`.
   */
  define({
    key: 'new.event_invitation',
    category: 'new',
    description: 'An invitation to a Meetup or Date Event, carrying the cost-share form link.',
    source: 'PDD §8.4, §12 (`event.invitation`); feature map §32 (New); PRD CS-4, CS-5, NOT-2',
    channels: ['email', 'sms', 'push', 'inbox'],
    variables: [
      'eventId',
      'eventTitle',
      'organizerName',
      'startsAt',
      'venueName',
      'estimateText',
      'rows',
      'products',
      'inviteUrl',
      'expiresAt',
      // TASK-172 · `EVT-15`: the Invitation Style banner; empty strings when unstyled.
      'styleBackground',
      'styleForeground',
    ],
    transactional: false,
    placeholder: false,
  }),
  /* To the organizer. P46 fires it on a counter-proposal; P47 adds the decision it asks for. */
  define({
    key: 'new.event_counter_proposal',
    category: 'new',
    description: 'A participant counter-proposed a share, time or venue.',
    source: 'PDD §8.4, §12 (`event.counter_proposal`); feature map §32 (New); PRD CS-5, CS-6',
    channels: ['email', 'push', 'inbox'],
    variables: ['eventId', 'eventTitle', 'participantName', 'proposal'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * A decision on an invitation, in either direction: P46 tells the organizer a
   * participant accepted or declined (PDD §8.4 "each response … → organizer
   * notification"); P47 tells a participant the organizer decided a
   * counter-proposal. `decision` is a sentence the trigger composes, so one
   * template serves both without branching on a status (PRD §12 q245).
   */
  define({
    key: 'new.event_decision',
    category: 'new',
    description:
      'A decision on an invitation: a participant accepted or declined, or the organizer decided a counter-proposal.',
    source: 'PDD §8.4, §12 (`event.decision`); feature map §32 (New); PRD CS-5, CS-6',
    channels: ['email', 'push', 'inbox'],
    variables: ['eventId', 'eventTitle', 'actorName', 'decision', 'stateText'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * The RPS family (P60 · `RPS-1`, `RPS-3`, `RPS-4`, `RPS-5`; PDD §9.1, §9.2, §12).
   *
   * Channels are `RPS-4`'s "via email/SMS/push" plus the inbox wherever the
   * message is still worth reading an hour later. The countdown has no inbox
   * row: a "one minute left" line found in an inbox afterwards is only noise.
   *
   * Every time is a **number of minutes**, never a clock time: the engine does
   * not know the recipient's zone, and "closes in 30 minutes" is true
   * everywhere. Every Play button is `RPS_PLAY_DEEP_LINK_TEMPLATE`, which the
   * engine turns into `https://jeiger.com/play/{gameId}` and
   * `jeiger://play/{gameId}`.
   *
   * `new.rps_challenge` and `new.rps_declined` are fired by P61, which owns the
   * accept/reject form; their payloads were declared by P60 so that prompt writes
   * a trigger rather than a template (PRD §12 q344).
   *
   * P61 made `new.rps_challenge` **the invitation itself** under the RPS
   * Challenge, sent in place of `new.event_invitation` (PRD §12 q347): PRD §7.1
   * step 4 wants the event details, the product pictures and the Accept / Reject
   * form in one message, so the payload gained the invitation's time, venue,
   * products and expiry.
   */
  define({
    key: 'new.rps_challenge',
    category: 'new',
    description: 'You were challenged to Rock-Paper-Scissors for a Date Event.',
    source: 'PDD §9.1, §12 (`rps.challenge`); feature map §32 (New); PRD RPS-1, CS-4; PRD §7.1',
    channels: ['email', 'sms', 'push', 'inbox'],
    variables: [
      'eventId',
      'eventTitle',
      'challengerName',
      'inviteUrl',
      'startsAt',
      'venueName',
      'products',
      'expiresAt',
    ],
    transactional: false,
    placeholder: false,
  }),
  define({
    /*
     * PDD §9.1: "invitee Accept via form ─▶ game.created ─▶ notify both (Play
     * deep link)". Sent to both players, because accepting opens the first pick
     * window at once (PRD §12 q341) — this message is also cycle 1's
     * `rps.cycle_opened` (q342).
     */
    key: 'new.rps_accepted',
    category: 'new',
    description:
      'A challenge was accepted: the match has started and the first pick window is open.',
    source: 'PDD §9.1, §12 (`rps.accepted`); feature map §32 (New); PRD RPS-2, RPS-4',
    channels: ['email', 'sms', 'push', 'inbox'],
    variables: ['gameId', 'eventId', 'eventTitle', 'bestOf', 'minutesLeft'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'new.rps_declined',
    category: 'new',
    description: 'Your challenge was declined, and the Date Event is cancelled.',
    source: 'PDD §9.1, §12 (`rps.declined`); feature map §32 (New); PRD RPS-1',
    channels: ['email', 'sms', 'push', 'inbox'],
    variables: ['eventId', 'eventTitle', 'challengeeName'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'new.rps_cycle_opened',
    category: 'new',
    description: 'A pick window opened; the Play button deep-links into the room.',
    source: 'PDD §9.2, §12 (`rps.cycle_opened`); feature map §32 (New); PRD RPS-3, RPS-4',
    channels: ['email', 'sms', 'push', 'inbox'],
    variables: ['gameId', 'eventId', 'eventTitle', 'cycleNo', 'minutesLeft', 'scoreText'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'new.rps_countdown',
    category: 'new',
    description:
      'A pick window is about to close and you have not picked (`rps.reminders` offsets).',
    source:
      'PDD §9.2, §12 (`rps.countdown`), §21 (`rps.reminders`); feature map §32 (New); PRD RPS-4',
    channels: ['email', 'sms', 'push'],
    variables: ['gameId', 'eventTitle', 'cycleNo', 'minutesLeft'],
    transactional: false,
    placeholder: false,
  }),
  define({
    /*
     * One trigger per player, because the sentence differs: `outcomeText` is
     * composed by the game module ("You won — …" / "You lost — …"), the
     * `decision` arrangement `new.event_decision` uses (PRD §12 q245).
     */
    key: 'new.rps_result',
    category: 'new',
    description: 'The match is decided; the loser is asked whether they will pay (TASK-211).',
    source: 'PDD §9.1, §12 (`rps.result`); feature map §32 (New); PRD RPS-3, RPS-5',
    channels: ['email', 'push', 'inbox'],
    variables: ['gameId', 'eventId', 'eventTitle', 'outcomeText'],
    transactional: false,
    placeholder: false,
  }),
  define({
    /*
     * Not in PDD §12's trigger family, and deliberately added (P58, PRD §12
     * q335). PDD §9.2 requires the outage fallback to notify: the event is
     * about to confirm on FIFTY_FIFTY terms that neither player agreed to and
     * no game decided, which is precisely the moment somebody must be told.
     * `new.rps_result` would be a lie — there is no result.
     */
    key: 'new.rps_fallback',
    category: 'new',
    description:
      'The game server was unavailable past `rps.outage_grace_minutes`; the cost falls back to a 50/50 split and the event proceeds.',
    source: 'PDD §9.2 (outage fallback); PRD RPS-5, RPS-6; PRD §12 q335',
    channels: ['email', 'push', 'inbox'],
    variables: ['eventId', 'eventTitle'],
    transactional: false,
    placeholder: false,
  }),
  /*
   * P76 · `HOME-5`, `COL-2`. The code rides the **email and SMS** only: push
   * and inbox link to `/gifts/received/:giftId`, where a signed-in recipient
   * issues a fresh code (the P46 rule — a credential never goes on an inbox
   * row). A `{ userId }` recipient therefore reaches the code in the app
   * until q247 lets the engine resolve an account's address; the email copy
   * says nothing about a code when `redeemCode` is empty.
   */
  define({
    key: 'new.gift_received',
    category: 'new',
    description: 'Someone sent you a product as a gift.',
    source: 'PDD §12 (`gift.received`); feature map §32 (New); PRD HOME-5',
    channels: ['email', 'sms', 'push', 'inbox'],
    variables: [
      'giftId',
      'productName',
      'businessName',
      'senderName',
      'expiresInDays',
      'redeemCode',
    ],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'new.gift_redeemed',
    category: 'new',
    description: 'A gift you sent was redeemed.',
    source: 'PDD §12 (`gift.redeemed`); feature map §32 (New); PRD HOME-5',
    channels: ['email', 'inbox'],
    variables: ['giftId', 'productName', 'businessName'],
    transactional: false,
    placeholder: false,
  }),
  define({
    key: 'new.wishlist_item_gifted',
    category: 'new',
    description: 'An item on your wishlist was gifted to you.',
    source: 'PDD §12 (`wishlist.item_gifted`); feature map §32 (New); PRD COL-2',
    channels: ['email', 'push', 'inbox'],
    variables: [
      'giftId',
      'productName',
      'businessName',
      'senderName',
      'expiresInDays',
      'redeemCode',
    ],
    transactional: false,
    placeholder: false,
  }),
] as const;

/**
 * P90d · §35 row 6: a platform campaign, email and push (the in-app half is
 * P90a's CMS announcements). One template, because the copy is the campaign's
 * own title and body. **No SMS**: a marketing text is the channel with the
 * strictest consent rules and nobody asked for it. Consent-only by family
 * (`NOTIFICATION_OPT_IN_CATEGORIES`), so the catalogue's `transactional: false`
 * is the least of what stands between it and an account.
 */
const marketingTemplates = [
  define({
    key: 'marketing.campaign',
    category: 'marketing',
    description:
      'A platform campaign to every consenting account in a country or a city. Sent only to accounts that opted in to marketing.',
    source:
      'Feature map §35 row 6 ("Email/push/app announcements, seasonal campaigns"); PRD CMS-1; PRD §12 q731',
    channels: ['email', 'push', 'inbox'],
    // P106e · `ads` is the email ad slots (`EmailAdsVariablesSchema`): always present,
    // `{ top, bottom }`, each `{ shown: false }` or a unit — copy guards with `{{#if ads.top.shown}}`.
    variables: ['title', 'body', 'campaignId', 'ads'],
    transactional: false,
    placeholder: false,
  }),
] as const;

/** Every notification template JEIGER knows about. */
export const NOTIFICATION_TEMPLATES = [
  ...accountTemplates,
  ...reviewsContentTemplates,
  ...businessTemplates,
  ...eventTemplates,
  ...datingTemplates,
  ...newFamilyTemplates,
  ...marketingTemplates,
] as const satisfies readonly NotificationTemplateDefinition[];

export type NotificationTemplateKey = (typeof NOTIFICATION_TEMPLATES)[number]['key'];

const byKey = new Map<string, NotificationTemplateDefinition>(
  NOTIFICATION_TEMPLATES.map((definition) => [definition.key, definition]),
);

/** Look up a template's definition, or `undefined` if it is not catalogued. */
export function notificationTemplate(key: string): NotificationTemplateDefinition | undefined {
  return byKey.get(key);
}

/** Narrow an arbitrary string to a catalogued key without throwing. */
export function isNotificationTemplateKey(value: string): value is NotificationTemplateKey {
  return byKey.has(value);
}

/** Every catalogued template in one family — the preference screen's grouping. */
export function templatesInCategory(
  category: NotificationCategory,
): readonly NotificationTemplateDefinition[] {
  return NOTIFICATION_TEMPLATES.filter((definition) => definition.category === category);
}

/**
 * The channels anything in a family can actually be sent on, in
 * `NOTIFICATION_CHANNELS` order (P90e · TASK-090e).
 *
 * A preference screen draws a toggle per channel, and a toggle for a channel no
 * template in the family uses is a switch that decides nothing: the marketing
 * family has no SMS (`marketing.campaign` lists none), and an "SMS" switch under
 * a consent heading would read as a promise the platform might text somebody
 * offers. Derived from the catalogue so a template that gains a channel gains
 * its toggle; the stored preference keeps every column either way.
 */
export function notificationFamilyChannels(
  category: NotificationCategory,
): readonly NotificationChannel[] {
  const used = new Set(templatesInCategory(category).flatMap((definition) => definition.channels));
  return NOTIFICATION_CHANNELS.filter((channel) => used.has(channel));
}

/**
 * The `(key, channel)` pairs that have a seeded row.
 *
 * The seeder and the admin console both need this, and deriving it in two places
 * is how a template ends up listed but never sent.
 */
export function templateChannelPairs(): readonly {
  readonly definition: NotificationTemplateDefinition;
  readonly channel: NotificationChannel;
}[] {
  return NOTIFICATION_TEMPLATES.flatMap((definition) =>
    definition.channels.map((channel) => ({ definition, channel })),
  );
}
