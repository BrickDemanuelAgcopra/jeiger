/**
 * Social and Content ▸ Comments — the rules each screen explains and edits
 * (`SOC-1`, `SOC-2`, `SOC-4`, `EVT-6`; feature map §19, §40 Social; P95 ·
 * TASK-095).
 *
 * ## Rules, never relationships
 *
 * No `/admin` route lists who is friends with whom, who follows whom, who
 * blocked whom or what anybody wrote to anybody — and that is a decision, not a
 * gap. The one reader of a conversation is the Support Console's
 * (`permission.user.impersonate`, a mandatory reason, an `admin_audit` row
 * before a single message is returned), whose own header calls platform-wide
 * browsing "a surveillance tool with a customer-service label on it". So each
 * Social screen is the §19 Super Admin column — "enable, connection settings",
 * "follower limits/rules", "messaging system, retention, moderation, rate
 * limits", "user moderation" — as config rows and flags, plus the trust cases
 * filed about that kind of thing, which is how a moderator actually meets it.
 *
 * ## The chat rows moved here from Dating (PRD §12 q446)
 *
 * P74 put Review Before You Send and the chat extras' rows on Dating ▸
 * Matching Rules because §40 had no chat console. They govern every chat — a
 * group's, an event's, a business inbox — so Messages owns them now and
 * Matching Rules links here. `ai-consoles.ts`' `ELSEWHERE` names this page for
 * the two `messaging.review_*` rows, and its test holds both halves.
 *
 * Pure data: no `server-only`, so the test imports it directly.
 */

import type { CaseEntityType } from '@jeiger/contracts';

import type { ConsoleRules } from '@/lib/dating-consoles';

export interface SocialConsole extends ConsoleRules {
  /** The case entity types whose reports this screen lists, read-only. */
  readonly cases: readonly CaseEntityType[];
}

export const SOCIAL_CONSOLES = {
  messages: {
    keys: [
      'messaging.max_message_length',
      'messaging.max_attachments_per_message',
      'messaging.group_participants_max',
      'messaging.free_dm_daily_limit',
      'messaging.new_conversation_rate',
      'messaging.message_rate',
      'messaging.retention_days',
      'messaging.retention_cron',
      'messaging.retention_batch_size',
      'messaging.business_inbox_auto_spam',
      // TASK-332, TASK-333 · `INB-2`: the business inbox's automatic messages and AI drafts.
      'inbox.automation_rules',
      'inbox.automation_sweep_cron',
      'inbox.reply_draft_prompt_key',
      'inbox.reply_draft_timeout_ms',
      // `review.reply_draft_prompt_key` is on Content ▸ Reviews, which shows the whole `review.` family.
      // P74's chat-safety panel and P71's extras (q446).
      'messaging.review_rules',
      'messaging.review_prompt_key',
      'messaging.gif_provider',
      'messaging.gif_rating',
      'messaging.gif_search_limit',
      'messaging.question_max_length',
      'upload.allowed_audio_mime_types',
      'upload.max_audio_bytes',
      /*
       * Not the three `media.*` voice-note rows P74 listed beside these:
       * Profiles ▸ Media edits the whole `media.` family through one prefix,
       * and a prefix cannot be half-owned (P85e) — so they were in two homes
       * from P74 to P95. Messages links there instead.
       */
    ],
    flags: ['review_before_send', 'chat_gifs', 'voice_notes', 'question_game'],
    grants: [],
    cases: ['message'],
  },
  friends: {
    keys: [
      'social.friends_max',
      'social.friend_requests_pending_max',
      'social.friend_request_cooloff_hours',
      'social.nearby_default_radius_km',
      'social.nearby_max_radius_km',
      'social.nearby_result_limit',
    ],
    flags: ['friends_enabled'],
    grants: [],
    cases: [],
  },
  followers: {
    keys: ['social.follow_limits'],
    flags: [],
    grants: [],
    cases: [],
  },
  blocks: {
    // A block needs no rule — it always works — so the one row here is the
    // report beside it: which reasons require a note.
    keys: ['social.report_note_required_for'],
    flags: [],
    grants: [],
    cases: ['user'],
  },
  /*
   * Content ▸ Comments. Event comments and event chat are P50's `event.*`
   * rows; group discussions are edited at Groups ▸ Discussions through the
   * `group.discussion` prefix, so they are listed as cases here and linked,
   * never claimed (a prefix cannot be half-owned).
   */
  comments: {
    keys: [
      'event.comments_enabled',
      'event.comment_max_length',
      'event.comment_thread_max_depth',
      'event.comment_rate_per_hour',
      'event.comment_retention_days',
      'event.chat_enabled',
      'event.chat_retention_days',
    ],
    flags: [],
    grants: [],
    cases: ['comment', 'discussion'],
  },
  /*
   * TASK-104c · `SOC-3`: the six `calls.*` rows, the `calls` flag (its
   * countries are where calling is available — there is no feature key,
   * q1061) and the cases filed about calls. The page adds the provider's
   * status and the outcome and quality figures, which nothing here lists.
   */
  calls: {
    keys: [
      'calls.rtc_provider',
      'calls.jitsi',
      'calls.limits',
      'calls.relay_only',
      'calls.require_reply',
      'calls.conversation_kinds',
    ],
    flags: ['calls'],
    grants: [],
    cases: ['call'],
  },
} as const satisfies Record<string, SocialConsole>;

export type SocialConsoleName = keyof typeof SOCIAL_CONSOLES;

/** Where each console lives. `comments` is Content's child, the rest Social's. */
export const SOCIAL_CONSOLE_PATHS = {
  messages: '/social/messages',
  calls: '/social/calls',
  friends: '/social/friends',
  followers: '/social/followers',
  blocks: '/social/blocks',
  comments: '/content/comments',
} as const satisfies Record<SocialConsoleName, string>;
