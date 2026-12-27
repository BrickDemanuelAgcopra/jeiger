import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  NOTIFICATION_TEMPLATES,
  isNotificationTemplateKey,
  notificationTemplate,
  templateChannelPairs,
  templatesInCategory,
  type NotificationTemplateKey,
} from '../src/notification-templates.js';
import {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CHANNELS,
  type NotificationChannel,
} from '../src/notifications.js';

/**
 * The Account family in catalogue order: the seven the P09 prompt names, plus
 * `account.password_reset`, which P10 added because PRD AUTH-3 requires a reset
 * and feature map §32's example list happens not to mention it, plus the two
 * P12 added — `AUTH-6`'s export needs a link to be sent somewhere, and feature
 * map §1's "Account recovery via support" needs an acknowledgement that does
 * not confirm whether the identifier matched — plus `account.email_change`,
 * which P30 added because feature map §1's "Email verification" row applies to
 * an account that already has an address and moving one is a different mail to
 * a different place.
 */
const ACCOUNT_KEYS = [
  'account.registration',
  'account.verification',
  'account.email_change',
  'account.password_reset',
  'account.otp',
  'account.security_alert',
  'account.deletion',
  'account.data_export_ready',
  'account.recovery_request',
  'account.billing_failure',
  'account.renewal',
  // P77 · CS-8, PAY-3: what a cost-share payer owes, was charged and got back.
  'account.settlement_payment_due',
  'account.settlement_charged',
  'account.settlement_refunded',
];

/** PDD §12's new trigger family, verbatim, mapped onto the `new.` namespace. */
const PDD_NEW_FAMILY = [
  'new.event_invitation',
  'new.event_counter_proposal',
  'new.event_decision',
  'new.rps_challenge',
  'new.rps_accepted',
  'new.rps_declined',
  'new.rps_cycle_opened',
  'new.rps_countdown',
  'new.rps_result',
  'new.gift_received',
  'new.gift_redeemed',
  'new.wishlist_item_gifted',
];

/*
 * The one key the `new` family has beyond PDD §12's list, and why (P58).
 *
 * PDD §9.2 says the outage fallback notifies, but §12's family predates that
 * sentence and has no trigger for it. The alternative was to send
 * `new.rps_result` for a match that produced no result, which would have been
 * a false statement to the two people paying for the date. Recorded as PRD §12
 * q331 rather than invented silently.
 */
const ADDED_NEW_KEYS = ['new.rps_fallback'];

describe('NOTIFICATION_TEMPLATES', () => {
  it('contains no duplicate keys', () => {
    const keys = NOTIFICATION_TEMPLATES.map((definition) => definition.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('names every key `<category>.<trigger>`, so the family is readable from the key', () => {
    for (const definition of NOTIFICATION_TEMPLATES) {
      expect(definition.key.startsWith(`${definition.category}.`)).toBe(true);
      expect(definition.key).toMatch(/^[a-z_]+\.[a-z0-9_]+$/u);
    }
  });

  it('covers all six trigger families', () => {
    for (const category of NOTIFICATION_CATEGORIES) {
      expect(templatesInCategory(category).length).toBeGreaterThan(0);
    }
  });

  it('is exactly the Account family, and no more', () => {
    expect(templatesInCategory('account').map((definition) => definition.key)).toEqual(
      ACCOUNT_KEYS,
    );
  });

  it("covers PDD §12's new trigger family verbatim, plus the documented additions", () => {
    expect(
      templatesInCategory('new')
        .map((definition) => definition.key)
        .toSorted(),
    ).toEqual([...PDD_NEW_FAMILY, ...ADDED_NEW_KEYS].toSorted());
  });

  it('cites the open question for every key beyond PDD §12', () => {
    for (const key of ADDED_NEW_KEYS) {
      const definition = NOTIFICATION_TEMPLATES.find((candidate) => candidate.key === key);
      expect(definition?.source).toMatch(/PRD §12 q\d+/u);
    }
  });

  it('gives every template at least one channel, all of them known', () => {
    for (const definition of NOTIFICATION_TEMPLATES) {
      expect(definition.channels.length).toBeGreaterThan(0);
      for (const channel of definition.channels) {
        expect(NOTIFICATION_CHANNELS as readonly NotificationChannel[]).toContain(channel);
      }
      expect(new Set(definition.channels).size).toBe(definition.channels.length);
    }
  });

  it('sources and describes every template — nothing here is unsourced', () => {
    for (const definition of NOTIFICATION_TEMPLATES) {
      expect(definition.source.length).toBeGreaterThan(0);
      expect(definition.description.length).toBeGreaterThan(0);
    }
  });
});

describe('placeholder and transactional flags', () => {
  it('marks the Account family and the keys P19, P22 and P42 fire as implemented', () => {
    // The rule is "copy ships with the prompt that fires the trigger", not
    // "only the Account family has copy". P09 shipped the ten Account keys;
    // P19 shipped `business.submission_verify`, because an add-a-business
    // submission whose verification link cannot be sent is a broken flow
    // rather than a pending one; P22 shipped the three `REV-1`/`COL-1` fires;
    // P42 shipped the two `GRP-2` join fires. A key added here without copy in
    // `apps/api`'s seeder fails the next assertion instead.
    const implemented = NOTIFICATION_TEMPLATES.filter((definition) => !definition.placeholder);
    expect(implemented.map((definition) => definition.key)).toEqual([
      ...ACCOUNT_KEYS,
      'reviews_content.new_review',
      'reviews_content.reply',
      'reviews_content.collection_invite',
      // P50's comment, like and discussion notices fire from `modules/event` and `modules/group`.
      'reviews_content.comment',
      'reviews_content.like',
      'reviews_content.discussion',
      // P83a's new-answer notice fires from `modules/content`'s Q&A (`QA-1`).
      'reviews_content.qa_answer',
      // P80's Request-a-Quote and appointment notices fire from `modules/services`.
      'business.lead',
      'business.quote_reply',
      'business.quote_received',
      'business.lead_update',
      'business.appointment_requested',
      'business.appointment_update',
      // TASK-309 · `BIZ-14`: what a business's own members are told.
      'business.message',
      'business.gift_purchased',
      'business.guest_reservation',
      'business.guest_waitlist',
      // P82's post notice fires from `modules/business`.
      'business.post_published',
      // P81's reservation and waitlist notices fire from `modules/restaurant`.
      'business.reservation_confirmed',
      'business.reservation_reminder',
      'business.waitlist_ready',
      'business.table_ready',
      'business.reservation_update',
      'business.waitlist_joined',
      // P97b · `RST-2`: the Guest Manager's two texts.
      'business.guest_text',
      'business.to_go_ready',
      // P99a · `AIP-1`: the receptionist's texted link and its message notice.
      'business.receptionist_link',
      'business.receptionist_message',
      // P101b · `ADS-3`: a lead an organization's routing rules sent to somebody.
      'business.lead_routed',
      'business.waitlist_update',
      // P85d's guest experience survey fires from `modules/restaurant`.
      'business.guest_survey',
      // TASK-267 (q1487): the decision on a submission, fired since P19.
      'business.approval',
      'business.submission_verify',
      // P44's venue request and theme notice fire from `modules/restaurant`.
      'business.venue_request',
      // TASK-282 · `EVT-26`: a QR payment's proof for the venue to confirm.
      'business.venue_payment_proof',
      // TASK-247c · `TRN-6`: a tournament's venue-hold request fires from `modules/restaurant`.
      'business.tournament_hold_request',
      'business.theme_product_used',
      // P79's review outcome and failed-charge notices fire from `modules/ads`.
      'business.ad_reviewed',
      'business.ad_payment_failed',
      // q1012's co-brand request fires from `modules/ads`' creative engine.
      'business.co_brand_requested',
      // P91b's failed-invoice notice and usage alert fire from `modules/monetization/public-api`.
      'business.api_payment_failed',
      // P106b: a partner statement that could not be charged.
      'business.partner_payment_failed',
      'business.api_usage_alert',
      // Catalogue order, not prompt order: P43's `events.new_event` is declared
      // before P42's two join templates.
      'events.new_event',
      // P48's attendee notices fire from `modules/rsvp`.
      'events.updated',
      'events.cancelled',
      // TASK-171 · `EVT-14`: the co-host notices fire from `modules/event`.
      'events.cohost_invited',
      // TASK-174 · `NOT-3`, `NOT-4`: the Meetup invitation, a blast to an emailed guest, the reminder.
      'events.meetup_invitation',
      'events.broadcast_contact',
      'events.meetup_reminder',
      // TASK-244i · `TRN-9`: the tournament notices fire from `modules/tournament`.
      'events.tournament_entry_confirmed',
      'events.tournament_partner_invited',
      'events.tournament_partner_invited_email',
      'events.tournament_waitlist_offer',
      'events.tournament_payment_due',
      // TASK-247c · `TRN-6`: the venue's answer to a hold request.
      'events.tournament_venue_hold_decision',
      'events.tournament_draw_published',
      'events.tournament_cancelled',
      'events.tournament_fee_bill_failed',
      // TASK-244d · `TRN-6`, `TRN-7`: the match notices fire from `modules/tournament`.
      'events.tournament_result_to_confirm',
      'events.tournament_result_disputed',
      'events.tournament_result_final',
      'events.tournament_match_scheduled',
      'events.tournament_match_called',
      'events.cohost_answered',
      'events.cancelled_by_cohost',
      'events.reminder',
      'events.rsvp_confirmed',
      // P86a's waitlist notices fire from `modules/rsvp` (`RSVP-2`).
      'events.waitlist_promoted',
      'events.waitlist_expired',
      // P86b's ticket notices fire from `modules/rsvp` (`RSVP-4`).
      'events.ticket_purchased',
      'events.ticket_refunded',
      'events.ticket_payout_sent',
      // P103a's dues notices fire from `modules/rsvp` (`RSVP-5`).
      'events.dues_renewal_upcoming',
      'events.dues_paid',
      'events.dues_payment_failed',
      'events.dues_lapsed',
      'events.dues_waived',
      'events.dues_refunded',
      'events.dues_payout_sent',
      // P103b's fundraising notices fire from `modules/rsvp` (`RSVP-5`).
      'events.donation_received',
      'events.donation_refunded',
      'events.pledge_reminder',
      'events.fundraising_payout_sent',
      'events.join_request',
      'events.join_approved',
      // P88a's organizer broadcast fires from `modules/notification/broadcasts` (`NOT-1`).
      'events.organizer_broadcast',
      // P49's saved-event notice fires from `modules/event`.
      'events.saved_event_updated',
      // TASK-282 · `EVT-26`: the venue's answer to a QR payment's proof.
      'events.venue_payment_decision',
      // TASK-243n · `RST-6`: lanes held for the head of a venue waitlist.
      'events.venue_waitlist_offer',
      'events.venue_booking_decision',
      // P67's match, message and expiring-match notices fire from `modules/dating`
      // and `modules/social` (catalogue order: the dating family precedes `new.*`).
      'dating.new_match',
      'dating.message',
      'dating.match_expiring',
      // P68's SuperSwipe notice, to the target.
      'dating.superswipe_received',
      // P69's Share Date link and its change notice, to a trusted contact.
      'dating.share_date',
      'dating.share_date_updated',
      // P70's verification outcomes, the re-verification ask and "ask match to verify".
      'dating.verification_approved',
      'dating.verification_rejected',
      'dating.reverify_required',
      'dating.verification_request',
      // P46's invitation, counter-proposal and decision fire from `modules/costshare`.
      'new.event_invitation',
      'new.event_counter_proposal',
      'new.event_decision',
      // P60's RPS family: the game module fires accepted, cycle opened,
      // countdown and result; P58 the fallback. Challenge and declined carry
      // copy and a declared payload for P61's accept/reject form (q344).
      'new.rps_challenge',
      'new.rps_accepted',
      'new.rps_declined',
      'new.rps_cycle_opened',
      'new.rps_countdown',
      'new.rps_result',
      'new.rps_fallback',
      // P76 · the gift family.
      'new.gift_received',
      'new.gift_redeemed',
      'new.wishlist_item_gifted',
      // P90d · a platform campaign: the copy is the campaign's own words.
      'marketing.campaign',
    ]);
  });

  it('marks exactly the Account family transactional', () => {
    // The rule matters: a transactional template ignores the user's category
    // preference, so widening it by accident would resurrect messages a user
    // switched off.
    const transactional = NOTIFICATION_TEMPLATES.filter((definition) => definition.transactional);
    expect(transactional.map((definition) => definition.key)).toEqual(ACCOUNT_KEYS);
  });

  it('gives a placeholder no variables — its payload belongs to the prompt that writes it', () => {
    for (const definition of NOTIFICATION_TEMPLATES) {
      if (definition.placeholder) expect(definition.variables).toEqual([]);
      else expect(definition.variables.length).toBeGreaterThan(0);
    }
  });

  it('declares distinct, non-empty variable names on every implemented template', () => {
    for (const definition of NOTIFICATION_TEMPLATES.filter((d) => !d.placeholder)) {
      expect(new Set(definition.variables).size).toBe(definition.variables.length);
      for (const variable of definition.variables) {
        expect(variable).toMatch(/^[a-zA-Z][a-zA-Z0-9]*$/u);
      }
    }
  });
});

describe('lookup helpers', () => {
  it('finds a catalogued key and returns undefined for anything else', () => {
    expect(notificationTemplate('account.otp')?.category).toBe('account');
    expect(notificationTemplate('account.OTP')).toBeUndefined();
    expect(notificationTemplate('')).toBeUndefined();
  });

  it('narrows a string to a template key', () => {
    const value: string = 'account.verification';
    if (isNotificationTemplateKey(value)) {
      expectTypeOf(value).toEqualTypeOf<NotificationTemplateKey>();
    }
    expect(isNotificationTemplateKey('account.verification')).toBe(true);
    expect(isNotificationTemplateKey('account.nope')).toBe(false);
  });

  it('expands the catalogue into one pair per seeded row', () => {
    const pairs = templateChannelPairs();
    expect(pairs.length).toBe(
      NOTIFICATION_TEMPLATES.reduce((total, d) => total + d.channels.length, 0),
    );
    expect(new Set(pairs.map((pair) => `${pair.definition.key}:${pair.channel}`)).size).toBe(
      pairs.length,
    );
  });
});
