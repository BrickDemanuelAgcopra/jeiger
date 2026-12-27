/**
 * The catalogue as `notification_templates` rows.
 *
 * One row per `(key, channel)` at the default locale, exactly as
 * `templateChannelPairs()` enumerates them. Two shapes come out of it:
 *
 *  - the ten **Account** templates, with the English copy from
 *    `account-copy.ts`, and P19's `business.submission_verify` from
 *    `business-copy.ts` — both `enabled: true`, because both are fired by code
 *    that exists;
 *  - every other catalogued key, as an **empty, disabled** row. The template is
 *    visible in the admin console and the preference screen from day one, and it
 *    cannot send anything, because its copy belongs to the prompt that builds
 *    the feature it announces.
 *
 * One function with two callers, as `insertConfigDefaults` and
 * `insertFlagDefaults` have:
 *
 *  - the **migration** that creates the table seeds it, so a freshly migrated
 *    database has the whole catalogue;
 *  - **`pnpm db:seed`** applies it again, so a template added to the catalogue
 *    after that migration reaches existing databases without a migration.
 *
 * Both are idempotent through `ON CONFLICT DO NOTHING`, and `DO NOTHING` rather
 * than an upsert for the reason `insertFlagDefaults` states: a seeder that
 * "restored defaults" every deploy would silently overwrite copy the marketing
 * team had just edited, and switch off a template they had just enabled.
 */

import {
  DEFAULT_AUDIENCE_RULE,
  DEFAULT_DELAY_POLICY,
  NOTIFICATION_TEMPLATES,
  templateChannelPairs,
  type NotificationChannel,
} from '@jeiger/contracts';

import type { ParameterisedQuery } from '../../config/seed/config-defaults.js';
import { ACCOUNT_COPY } from './account-copy.js';
import { BUSINESS_COPY } from './business-copy.js';
import { CONTENT_COPY } from './content-copy.js';
import { COHOST_COPY } from './cohost-copy.js';
import { MEETUP_INVITATION_COPY } from './meetup-invitation-copy.js';
import { EVENT_COPY } from './event-copy.js';
import { GROUP_COPY } from './group-copy.js';
import { INVITATION_COPY } from './invitation-copy.js';
import { RSVP_COPY } from './rsvp-copy.js';
import { RSVP_TICKET_COPY } from './rsvp-ticket-copy.js';
import { RSVP_DUES_COPY } from './rsvp-dues-copy.js';
import { RSVP_FUNDRAISING_COPY } from './rsvp-fundraising-copy.js';
import { RSVP_WAITLIST_COPY } from './rsvp-waitlist-copy.js';
import { SAVED_EVENT_COPY } from './saved-event-copy.js';
import { COMMUNITY_COPY } from './community-copy.js';
import { VENUE_COPY } from './venue-copy.js';
import { RPS_COPY } from './rps-copy.js';
import { DATING_COPY } from './dating-copy.js';
import { GIFT_COPY } from './gift-copy.js';
import { SETTLEMENT_COPY } from './settlement-copy.js';
import { ADS_COPY } from './ads-copy.js';
import { BUSINESS_PAGE_COPY } from './business-page-copy.js';
import { RESTAURANT_COPY } from './restaurant-copy.js';
import { SURVEY_COPY } from './survey-copy.js';
import { SERVICES_COPY } from './services-copy.js';
import { QA_COPY } from './qa-copy.js';
import { BROADCAST_COPY } from './broadcast-copy.js';
import { MARKETING_COPY } from './marketing-copy.js';
import { PUBLIC_API_COPY } from './public-api-copy.js';
import { PARTNER_BILLING_COPY } from './partner-billing-copy.js';
import { RECEPTIONIST_COPY } from './receptionist-copy.js';
import { ORGANIZATION_COPY } from './organization-copy.js';
import { CO_BRAND_COPY } from './co-brand-copy.js';
import { TOURNAMENT_COPY } from './tournament-copy.js';
import { TOURNAMENT_HOLD_COPY } from './tournament-hold-copy.js';
import { VENUE_MANUAL_PAYMENT_COPY } from './venue-manual-payment-copy.js';
import { BUSINESS_STAFF_COPY } from './business-staff-copy.js';
import { VENUE_WAITLIST_COPY } from './venue-waitlist-copy.js';

/**
 * The templates that ship with copy.
 *
 * P09's ten Account keys, plus `business.submission_verify` from P19, the three
 * Reviews & content keys from P22 and the two `GRP-2` join keys from P42 — each
 * shipped by the prompt that fires it. The rule is "copy ships with the prompt
 * that fires the trigger", not "only the Account family has copy", and this is
 * where the two readings diverge. Everything not in this map is seeded empty
 * and disabled.
 */
const SEEDED_COPY = {
  ...ACCOUNT_COPY,
  ...BUSINESS_COPY,
  ...CONTENT_COPY,
  ...GROUP_COPY,
  // P43 · `events.new_event`.
  ...EVENT_COPY,
  // P44 · the venue request, the theme-product notice and the venue's decision.
  ...VENUE_COPY,
  // P46 · the invitation, the counter-proposal and the decision.
  ...INVITATION_COPY,
  // P48 · the RSVP confirmation, the reminder, and the update and cancellation notices.
  ...RSVP_COPY,
  // P86a · the waitlist promotion and its expiry.
  ...RSVP_WAITLIST_COPY,
  ...RSVP_TICKET_COPY,
  ...RSVP_DUES_COPY,
  ...RSVP_FUNDRAISING_COPY,
  // P49 · the saved-event update.
  ...SAVED_EVENT_COPY,
  // P50 · the comment, like and discussion notices.
  ...COMMUNITY_COPY,
  // P58 · the RPS outage fallback; P60 · the rest of the RPS family.
  ...RPS_COPY,
  // P67 · the match, the match message and the expiring-match notice.
  ...DATING_COPY,
  // P76 · the gift received, gift redeemed and wishlist-item-gifted notices.
  ...GIFT_COPY,
  // P77 · what a cost-share payer owes, was charged and got back.
  ...SETTLEMENT_COPY,
  // P79 · a campaign's review outcome and a failed advertising charge.
  ...ADS_COPY,
  // P80 · the Request-a-Quote lead, quote and appointment notices.
  ...SERVICES_COPY,
  // P81 · the reservation and waitlist notices, including the SMS updates.
  ...RESTAURANT_COPY,
  // P85d · `REV-3`: the guest experience survey, SMS and email.
  ...SURVEY_COPY,
  // P82 · `PAGE-1`: the business post notice.
  ...BUSINESS_PAGE_COPY,
  // P83a · `QA-1`: the new-answer notice, to the asker and the followers.
  ...QA_COPY,
  // P88a · `NOT-1`: the organizer broadcast.
  ...BROADCAST_COPY,
  // P90d · a platform campaign, email/push/inbox (opt-in family `marketing`).
  ...MARKETING_COPY,
  // P91b · `MON-3`: a failed API invoice and a usage alert, to the billing member.
  ...PUBLIC_API_COPY,
  ...PARTNER_BILLING_COPY,
  // P99a · `AIP-1`: the receptionist's texted link and its message notice.
  ...RECEPTIONIST_COPY,
  // P101b · `ADS-3`: a lead an organization's routing rules sent to somebody.
  ...ORGANIZATION_COPY,
  // q1012 · `ADS-3`: an organization asks a listing to co-brand an advertisement.
  ...CO_BRAND_COPY,
  // TASK-171 · `EVT-14`: the co-host invitation, its answer and a co-host's cancel.
  ...COHOST_COPY,
  ...MEETUP_INVITATION_COPY,
  // TASK-244i · `TRN-9`: the tournament player and organizer notices.
  ...TOURNAMENT_COPY,
  // TASK-247c · `TRN-6`, `RST-7`: a tournament's venue-hold request and the venue's answer.
  ...TOURNAMENT_HOLD_COPY,
  // TASK-243n · `RST-6`: lanes held for the head of a venue waitlist.
  ...VENUE_WAITLIST_COPY,
  // TASK-282 · `EVT-26`: a QR payment's proof to the venue and the venue's answer.
  ...VENUE_MANUAL_PAYMENT_COPY,
  // TASK-309 · `BIZ-14`: a message, a gift sold, a guest's reservation, a new party.
  ...BUSINESS_STAFF_COPY,
};

/**
 * The locale every seeded row is written at.
 *
 * A constant rather than `ConfigStore.get('notification.default_locale')`: the
 * seeder runs inside a migration, where there is no DI container and no config
 * row to read yet. The config key is what *resolution* falls back to; this is
 * what the shipped rows are written as, and the two say `en` for the same
 * reason — the P09 prompt seeds the Account family in `en`.
 */
export const SEED_LOCALE = 'en';

export interface TemplateDefaultRow {
  readonly key: string;
  readonly channel: NotificationChannel;
  readonly locale: string;
  readonly subject: string;
  readonly body: string;
  readonly deepLinkTpl: string | null;
  readonly enabled: boolean;
}

/** Every catalogued `(key, channel)` pair at its shipped default. */
export function templateDefaultRows(): TemplateDefaultRow[] {
  return templateChannelPairs().map(({ definition, channel }) => {
    const copy = SEEDED_COPY[definition.key]?.[channel];

    // A placeholder is empty *and* disabled. Either alone would be worse than
    // both: an enabled empty template sends blank messages, and a disabled one
    // carrying copy looks ready to someone who only checks the body.
    if (copy === undefined) {
      return {
        key: definition.key,
        channel,
        locale: SEED_LOCALE,
        subject: '',
        body: '',
        deepLinkTpl: null,
        enabled: false,
      };
    }

    return {
      key: definition.key,
      channel,
      locale: SEED_LOCALE,
      subject: copy.subject ?? '',
      body: copy.body,
      deepLinkTpl: copy.deepLinkTpl ?? null,
      enabled: true,
    };
  });
}

/** Every template that ships email copy (the 2026-11-09 email frame migration). */
export function emailTemplateKeysWithCopy(): string[] {
  return templateDefaultRows()
    .filter((row) => row.channel === 'email' && row.enabled)
    .map((row) => row.key);
}

/**
 * Insert the defaults, leaving any existing row alone.
 *
 * One statement with an `unnest`, like the config and flag seeders: the
 * catalogue is already 52 templates across 150-odd rows, and that many
 * round-trips inside a migration's transaction is that many chances for a
 * pre-deploy job to time out on a slow link.
 */
export async function insertTemplateDefaults(executor: ParameterisedQuery): Promise<void> {
  const rows = templateDefaultRows();
  /* c8 ignore next -- unreachable while the catalogue is non-empty; kept so the
     function stays total if it is ever emptied. */
  if (rows.length === 0) return;

  await executor.query(
    `INSERT INTO notification_templates
       (key, channel, locale, subject, body, deep_link_tpl, enabled, sender,
        delay_policy, audience_rule, frequency_cap, throttle_json, version, updated_by, updated_at)
     SELECT key, channel, locale, subject, body, deep_link_tpl, enabled, NULL,
            $8::jsonb, $9::jsonb, NULL, NULL, 0, NULL, now()
       FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::boolean[])
              AS t(key, channel, locale, subject, body, deep_link_tpl, enabled)
     ON CONFLICT (key, channel, locale) DO NOTHING`,
    [
      rows.map((row) => row.key),
      rows.map((row) => row.channel),
      rows.map((row) => row.locale),
      rows.map((row) => row.subject),
      rows.map((row) => row.body),
      rows.map((row) => row.deepLinkTpl),
      rows.map((row) => row.enabled),
      JSON.stringify(DEFAULT_DELAY_POLICY),
      JSON.stringify(DEFAULT_AUDIENCE_RULE),
    ],
  );
}

/** How many templates the catalogue holds — for the seeder's log line. */
export const TEMPLATE_COUNT = NOTIFICATION_TEMPLATES.length;

/**
 * Give a still-untouched placeholder row the copy that has since shipped.
 *
 * `insertTemplateDefaults` is `DO NOTHING`, which is right for a row somebody
 * may have edited and wrong for a row nobody has: a database migrated before a
 * prompt wrote its copy keeps the empty, disabled placeholder forever, and the
 * trigger that prompt added logs `no_template` on every send. So this fills a
 * row **only while it is provably the seeder's own** — `version = 0`, no
 * `updated_by`, an empty body and disabled. The first administrator save bumps
 * the version and sets `updated_by`, after which the row is theirs and this
 * never touches it again.
 *
 * `keys` narrows it to the templates one migration introduces; omitted, it
 * fills every catalogued row that has copy, which is what `pnpm db:seed` wants.
 */
export async function fillTemplatePlaceholders(
  executor: ParameterisedQuery,
  keys?: readonly string[],
): Promise<void> {
  const rows = templateDefaultRows().filter(
    (row) => row.enabled && (keys === undefined || keys.includes(row.key)),
  );
  if (rows.length === 0) return;

  await executor.query(
    `UPDATE notification_templates AS t
        SET subject = s.subject, body = s.body, deep_link_tpl = s.deep_link_tpl,
            enabled = true, updated_at = now()
       FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[])
              AS s(key, channel, locale, subject, body, deep_link_tpl)
      WHERE t.key = s.key AND t.channel = s.channel AND t.locale = s.locale
        AND t.version = 0 AND t.updated_by IS NULL AND t.body = '' AND t.enabled = false`,
    [
      rows.map((row) => row.key),
      rows.map((row) => row.channel),
      rows.map((row) => row.locale),
      rows.map((row) => row.subject),
      rows.map((row) => row.body),
      rows.map((row) => row.deepLinkTpl),
    ],
  );
}

/**
 * Replace the copy of a row **no administrator has ever saved** with the copy
 * that ships now (P61).
 *
 * `fillTemplatePlaceholders` reaches only empty placeholders, which is right
 * for a template getting its first copy and wrong for one whose shipped copy a
 * later prompt had to change — P61 turned `new.rps_challenge` into the
 * invitation itself, so a database migrated at P60 would keep a challenge that
 * shows no time, no venue and no product pictures. This updates a row while it
 * is still **provably the seeder's own**: `version = 0` and no `updated_by`. The
 * first administrator save bumps the version and sets `updated_by`, so an edited
 * row is never overwritten, whatever it says.
 *
 * `keys` is required: unlike filling a placeholder, replacing copy is a
 * decision a migration names template by template. `channels` narrows it
 * further, so a change to one channel's look (the 2026-11-09 email frame)
 * leaves the other channels' rows as they are.
 */
export async function refreshSeededTemplateCopy(
  executor: ParameterisedQuery,
  keys: readonly string[],
  channels?: readonly NotificationChannel[],
): Promise<void> {
  const rows = templateDefaultRows().filter(
    (row) =>
      row.enabled &&
      keys.includes(row.key) &&
      (channels === undefined || channels.includes(row.channel)),
  );
  if (rows.length === 0) return;

  await executor.query(
    `UPDATE notification_templates AS t
        SET subject = s.subject, body = s.body, deep_link_tpl = s.deep_link_tpl,
            enabled = true, updated_at = now()
       FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[])
              AS s(key, channel, locale, subject, body, deep_link_tpl)
      WHERE t.key = s.key AND t.channel = s.channel AND t.locale = s.locale
        AND t.version = 0 AND t.updated_by IS NULL`,
    [
      rows.map((row) => row.key),
      rows.map((row) => row.channel),
      rows.map((row) => row.locale),
      rows.map((row) => row.subject),
      rows.map((row) => row.body),
      rows.map((row) => row.deepLinkTpl),
    ],
  );
}
