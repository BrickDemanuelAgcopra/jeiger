/**
 * What each Dating console (and the verification rules panel) explains —
 * one table, read by the pages and by `test/unit/dating-consoles.test.ts`
 * (P74 · TASK-074; feature map §15, §19, §30, §40).
 *
 * ## A rule another surface owns is explained, not edited
 *
 * Every figure these screens show is a `config` row, a `feature_flags` state or
 * an entitlement-matrix cell, and each already has its one editor: the config
 * editor (`SettingsScreen`, `permission.config.edit`), System ▸ Feature Flags
 * and Subscriptions ▸ Entitlements. A Dating page shows the keys its feature
 * reads *through that same editor*, the flags' states read-only with a link, and
 * the grants by name with a link — so there is no second place for a scope
 * field, a validator or an audit call to be forgotten (the P54/P64 rule).
 *
 * ## Typed against the catalogues, and swept against them too
 *
 * `satisfies` makes a misspelt key a compile error; the unit test additionally
 * asserts every key is catalogued at runtime and that no two pages claim the
 * same config key, so a row has one home.
 *
 * Pure data: no `server-only`, so the test imports it directly.
 */

import type { ConfigKey, FeatureKey, FlagKey } from '@jeiger/contracts';

export interface ConsoleRules {
  /** Config rows shown through the one config editor, in this order. */
  readonly keys: readonly ConfigKey[];
  /** Flags whose state is shown read-only, edited at System ▸ Feature Flags. */
  readonly flags: readonly FlagKey[];
  /** Entitlement cells named, edited at Subscriptions ▸ Entitlements. */
  readonly grants: readonly FeatureKey[];
}

export const DATING_CONSOLES = {
  'people-feed': {
    keys: [
      'dating.daily_like_quota',
      'quota.reset_timezone',
      'quota.reset_cron',
      'quota.reconcile_cron',
      'dating.weights',
      'dating.candidate_pool_size',
      'dating.candidate_cache_seconds',
    ],
    flags: [],
    grants: ['dating.likes.unlimited', 'dating.backtrack'],
  },
  discover: {
    keys: [
      'discover.recommended_count',
      'discover.refresh_time',
      'discover.refresh_cron',
      'discover.compatibility_weights',
      'discover.precompute_lookback_days',
    ],
    flags: ['discover'],
    grants: [],
  },
  'matching-rules': {
    /*
     * P87c · `EVT-10` adds `dating.instant_match_rules` here rather than on a
     * child of its own: §40 gives Instant Match no node, and the second way a
     * match comes to exist belongs beside the first (P85e's rule). §29 sells
     * no tier of it, so it names no grant — `instant_match` is the whole of
     * the switch (PRD §12 q543).
     */
    keys: [
      'match.default_expiry_hours',
      'match.extend_hours',
      'match.extend_limit',
      'match.expiring_notice_hours',
      'match.first_move_rules',
      'dating.mode_off_effects',
      'dating.instant_match_rules',
    ],
    flags: ['opening_moves', 'instant_match'],
    grants: ['dating.extend', 'dating.rematch'],
  },
  /*
   * `'match-chat'` lived here from P74 to P95: the chat-safety panel and the
   * chat extras' rows had no §40 node (PRD §12 q446). They govern every chat,
   * not only a match's, so P95 moved them to Social ▸ Messages
   * (`lib/social-consoles.ts`) and Matching Rules links there.
   */
  'liked-you': {
    keys: [],
    flags: ['liked_you'],
    grants: ['dating.liked_you.full'],
  },
  'notes-superswipes-spotlights': {
    keys: [
      'messaging.note_max_length',
      'dating.spotlight_minutes',
      'dating.spotlight_multiplier',
      'wallet.expiry_sweep_cron',
    ],
    flags: [],
    grants: ['dating.note', 'dating.superswipe', 'dating.spotlight'],
  },
  'travel-snooze-incognito': {
    keys: ['snooze.durations'],
    flags: ['travel_mode', 'snooze_mode'],
    grants: ['geo.travel_mode', 'dating.incognito'],
  },
  'share-date': {
    keys: [
      'share_date.expiry_hours_after_end',
      'share_date.max_contacts',
      'date_event.require_match',
    ],
    flags: ['share_date', 'suggest_a_date'],
    grants: [],
  },
  /*
   * P105d · `DATE-7`'s Bee: the four working numbers and the prompt key
   * (`/admin/dating/bee`'s `rules` and `ai.promptKey`, "edited at
   * /admin/config (bee.*)"), and the pilot's flag. Bee is sold by no plan
   * cell — the pilot is an invite list (q1083).
   */
  'bee-experiments': {
    keys: [
      'bee.daily_proposals',
      'bee.shortlist_size',
      'bee.proposal_expiry_hours',
      'bee.ai_timeout_ms',
      'bee.proposal_prompt_key',
    ],
    flags: ['bee_pilot'],
    grants: [],
  },
  /** Trust & Safety ▸ Verification's rules panel (P70 left it to P74). */
  verification: {
    keys: [
      'verification.photo_rules',
      'verification.retry_rules',
      'verification.face_compare_provider',
      'verification.id_provider',
      'verification.id_accepted_documents',
      'trust.location_spoof_rules',
    ],
    flags: ['photo_verification', 'id_verification', 'photo_verification_required'],
    grants: [],
  },
} as const satisfies Record<string, ConsoleRules>;

export type DatingConsole = keyof typeof DATING_CONSOLES;

/** Where each kind of rule is edited in this console. */
export const RULE_EDITORS = {
  flags: '/system/feature-flags',
  grants: '/subscriptions/entitlements',
  consumables: '/subscriptions/consumables',
} as const;
