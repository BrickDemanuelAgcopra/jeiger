/**
 * What each AI console explains rather than edits — one table, read by the
 * pages and by `test/unit/ai-consoles.test.ts` (`AI-1`, feature map §33, §40 ·
 * P84d · TASK-084d).
 *
 * `dating-consoles.ts`'s shape and `qa-console.ts`'s posture, for a section
 * whose nine children span seven API modules. `satisfies` makes a misspelt key
 * a compile error; the unit test sweeps the same lists against the shipped
 * catalogues, so a key renamed in `@jeiger/contracts` fails here rather than
 * rendering an empty panel.
 *
 * ## Two of these screens own no rule at all, and that is the interesting part
 *
 * The rule this section inherits is "a rule another surface owns is explained,
 * not edited", and applying it turned up something a reviewer would not guess:
 * **the AI console is not the first home of every AI rule**. Content ▸ Q&A
 * claims the `qa.rag_*` rows (P83d) and Social ▸ Messages claims
 * `messaging.review_*` — P74 first put them on Dating ▸ Matching Rules, naming
 * this very node as somebody else's future work (PRD §12 q446), and P95 moved
 * them to the chat console once one existed.
 *
 * The temptation is to take the rows back here.
 * {@link ELSEWHERE} is the answer instead: AI ▸ Assistant and AI ▸ Safety
 * Models **name** those keys and link to the screen that edits them. One config
 * row, one home — and the home is the screen whose operator manages the
 * feature, not the screen whose section the key's subject happens to be about.
 * The test asserts the split in both directions, so taking a row back means
 * deleting it there first.
 *
 * ## Why {@link AI_CONSOLES} has a `generation` entry and §40 has no such node
 *
 * §33 has five rows and §40 gives the section nine children, and the two do not
 * line up: "AI event generation & description writing" and "AI event planner /
 * gift suggestions / RPS trash-talk" have no node of their own. P55's rule —
 * a screen §40 gives no node goes on a page that already exists — puts them on
 * the **section landing**, which is what the Events landing already does for
 * §11's Super Admin column. Inventing *AI ▸ Generation* would break the one
 * test holding `nav.ts` to the document.
 *
 * Pure data: no `server-only`, so the test imports it directly.
 */

import type { ConfigKey, FeatureKey, FlagKey } from '@jeiger/contracts';

import type { ConsoleRules } from '@/lib/dating-consoles';

export type { ConsoleRules };

/**
 * One entry per screen. The keys are nav slugs under `/ai`, except
 * `generation`, which is the section landing (see the header).
 */
export const AI_CONSOLES = {
  /*
   * The landing. §33 rows 2 and 4 — the three features a person triggers and
   * waits for, plus the one a job writes for a game.
   *
   * `rps.trash_talk_*` is deliberately absent: Games ▸ Rules edits the whole
   * `rps.` family through a prefix, so the landing names those three rows in
   * prose and links there. `event.ai_generate` is the only grant, because §29
   * sells "AI events" once and the planner spends the same quota — a second
   * key for either would refuse every account at `can()`'s `plan` step (q543).
   */
  generation: {
    keys: [
      'event.ai_draft_prompt_key',
      'event.ai_draft_timeout_ms',
      'event.ai_plan_prompt_key',
      'event.ai_plan_timeout_ms',
      'event.ai_plan_candidates',
      'gift.suggest_prompt_key',
      'gift.suggest_timeout_ms',
      'gift.suggest_candidates',
    ],
    flags: ['ai_event_planner', 'ai_gift_suggestions', 'rps_trash_talk'],
    grants: ['event.ai_generate'],
  },
  /*
   * Everything behind the assistant is `qa.*`, and Content ▸ Q&A owns those
   * rows. So this screen owns none, and says so.
   */
  assistant: {
    keys: [],
    flags: ['ai_assistant', 'ai_business_qa'],
    grants: ['ai.assistant'],
  },
  search: {
    keys: ['search.vector', 'search.nl'],
    flags: [],
    grants: [],
  },
  'summaries-insights': {
    keys: [
      'business.ai_digest_prompt_key',
      'business.ai_digest_timeout_ms',
      'business.ai_digest_grounding',
      'business.ai_digest_refresh',
      'business.ai_digest_sweep_cron',
      'business.ai_digest_sweep_max',
      'business.portfolio_ai_prompt_key',
      'services.lead_summary_prompt_key',
      'services.lead_summary_timeout_ms',
    ],
    flags: ['ai_business_digest', 'ai_lead_summaries'],
    grants: [],
  },
  /*
   * P84c gave `AiEnginePort` a `vision()` and `photo.insights` is its one
   * caller, so this screen has a real capability to report and a real ceiling
   * to show. Menu Vision and photo recognition are TASK-085's, and the screen
   * says which is which rather than implying the whole row works.
   */
  vision: {
    keys: ['ai.max_images_per_call'],
    flags: ['menu_vision'],
    grants: ['menu_vision'],
  },
  /*
   * P99d · §23's phone system: feature map §23's Super Admin column
   * ("telephony provider, voice catalog, RAG/LLM config, retention/security")
   * is these thirteen rows, the flag and the grant — no other screen claims
   * any `receptionist.*` row, so the whole family lives here.
   * `receptionist.host_phrases` is P99b's Host mode: the words are the
   * receptionist's (a phrase book resolved exactly like `receptionist.phrases`),
   * while what a restaurant may book is Restaurants ▸ Reservations' rules.
   */
  'receptionist-host': {
    keys: [
      'receptionist.telephony_providers',
      'receptionist.languages',
      'receptionist.voices',
      'receptionist.turn_prompt_key',
      'receptionist.summary_prompt_key',
      'receptionist.turn_timeout_ms',
      'receptionist.faq_top_k',
      'receptionist.phrases',
      'receptionist.host_phrases',
      'receptionist.call_limits',
      'receptionist.spam',
      'receptionist.retention',
      'receptionist.retention_cron',
    ],
    flags: ['ai_receptionist'],
    grants: ['receptionist'],
  },
  'profile-photo-guidance': {
    keys: [
      'profile.guidance_prompt_key',
      'profile.guidance_timeout_ms',
      'profile.photo_insights_prompt_key',
      'profile.photo_insights_timeout_ms',
      'profile.photo_insights_max',
    ],
    flags: ['ai_photo_feedback'],
    grants: ['photo.insights'],
  },
  /*
   * Review-Before-Send's two rows live on Social ▸ Messages (q446), so
   * what is left here is the moderation family — which no screen claimed.
   *
   * P85e added the media detectors' four rows. They belong here and not on
   * Profiles ▸ Media, which edits `media.*` — that screen is about what an
   * upload *is* (sizes, variants, poster frames) and these are about what a
   * model is asked and what its answer does, which is this screen's subject and
   * already `moderation.thresholds`' home.
   *
   * The **text** detectors' rows are deliberately absent and are in
   * {@link ELSEWHERE} instead: `trust.*` is edited under one prefix at Trust &
   * Safety ▸ Rules, and claiming eight of that family here would leave the rest
   * of it with two editors and no way to tell which one an operator should
   * trust. `blur_thresholds` is a second key rather than a wider one for the
   * reason ADR-099 gives: holding an item for a person and hiding it until
   * somebody asks are separate judgements.
   */
  'safety-models': {
    keys: [
      'moderation.thresholds',
      'moderation.blur_thresholds',
      'moderation.media_prompt_key',
      'moderation.media_timeout_ms',
      'moderation.media_vision_image',
      'moderation.media_review_required',
      'moderation.prohibited_terms',
    ],
    flags: ['review_before_send', 'media_ai_moderation', 'trust_detectors'],
    grants: [],
  },
  /*
   * The platform-wide `ai.*` family, minus the retention window, which belongs
   * beside the numbers it truncates.
   *
   * `ai.enabled` is here rather than on the landing because this is the screen
   * an operator reaches for when they mean "turn AI off", and the kill switch
   * is an ordinary audited `config` row — `/admin/ai` offers no toggle of its
   * own, deliberately, so there is one write path and one audit trail.
   */
  'models-prompts': {
    keys: [
      'ai.enabled',
      'ai.providers',
      'ai.models',
      'ai.model_pricing',
      'ai.max_input_tokens',
      'ai.max_output_tokens',
      'ai.timeout_ms',
      'ai.default_daily_limit',
      'ai.prompt_pack_version',
    ],
    flags: [],
    grants: [],
  },
  'usage-cost': {
    keys: ['ai.usage_retention_days'],
    flags: [],
    grants: [],
  },
} as const satisfies Record<string, ConsoleRules>;

export type AiConsole = keyof typeof AI_CONSOLES;

/**
 * Rules an AI screen explains and another screen edits.
 *
 * The value is where the row is written from. The test asserts that every key
 * here is claimed by that screen's own table and by none of the AI ones, so
 * the two halves cannot both think they own a row — and cannot both stop
 * owning it either, which is the quieter failure.
 */
export const ELSEWHERE = {
  'qa.rag_prompt_key': '/content/q-a',
  'qa.rag_timeout_ms': '/content/q-a',
  'qa.rag_grounding': '/content/q-a',
  'messaging.review_rules': '/social/messages',
  'messaging.review_prompt_key': '/social/messages',
  /*
   * P85e · the five text detectors and the Deception Detector. Trust & Safety ▸
   * Rules edits the whole `trust.` family through a prefix, and a prefix cannot
   * be half-owned: taking these eight would leave the other `trust.*` rows on a
   * screen that no longer shows all of them, which is worse than the split.
   *
   * The *findings* they produce, and the per-detector false-positive rate that
   * makes a threshold tunable at all, are at T&S ▸ Spam/Fraud/Deception — the
   * console this page links to, and which itself edits nothing.
   */
  'trust.detector_thresholds': '/trust-safety/rules',
  'trust.detector_flag_thresholds': '/trust-safety/rules',
  'trust.detector_prompt_key': '/trust-safety/rules',
  'trust.detector_timeout_ms': '/trust-safety/rules',
  'trust.detector_max_chars': '/trust-safety/rules',
  'trust.detector_reasons': '/trust-safety/rules',
  'trust.deception_scan_cron': '/trust-safety/rules',
  'trust.deception_lookback_days': '/trust-safety/rules',
} as const satisfies Readonly<Record<string, string>>;

/** Where a rule this section explains is actually edited. `RULE_EDITORS`' shape. */
export const AI_RULE_EDITORS = {
  flags: '/system/feature-flags',
  grants: '/subscriptions/entitlements',
  config: '/system/global-settings',
  prompts: '/ai/models-prompts',
  usage: '/ai/usage-cost',
  qa: '/content/q-a',
  matchChat: '/social/messages',
  rps: '/games/rules',
  audit: '/system/audit-logs',
} as const;

/**
 * What a prompt decision can have been, for the URL it comes back on.
 *
 * Here rather than beside the action, because a `'use server'` module may
 * export **only** async functions — `lib/qa-console.ts` records the same rule.
 */
export const PROMPT_OUTCOMES = ['created', 'activated', 'deactivated'] as const;
export type PromptOutcome = (typeof PROMPT_OUTCOMES)[number];

/**
 * The AI capabilities, in the order every screen lists them.
 *
 * `AI_CAPABILITIES`' own order, restated as a type-checked tuple so a reader
 * of a status table sees chat before the three nobody has wired yet.
 */
export const CAPABILITY_BLURB: Readonly<Record<string, string>> = {
  chat: 'Every generated sentence on the platform: descriptions, summaries, highlights, guidance, banter.',
  embed: 'Vectors for semantic search. Read by the indexer, not by a person.',
  vision:
    'Prompts sent with photographs. Three callers: photo feedback on a person’s own pictures, the media detectors on every upload, and Menu Vision on a restaurant’s menu.',
  transcribe:
    'Speech to text. Voice search, and a recorded receptionist call before it is summarised.',
  speak: 'Text to speech. Nothing calls it yet.',
};

/**
 * Why a capability is unavailable, in words an operator can act on.
 *
 * One reason per remedy — the API's own argument for answering them
 * separately rather than as one `available: false`. P91c added the fifth: a
 * vendor an administrator disabled in the integration registry.
 */
export const CAPABILITY_REASON: Readonly<Record<string, string>> = {
  not_selected: 'No provider is chosen for it in `ai.providers`.',
  unsupported: 'The chosen vendor has no such API.',
  no_adapter: 'This build does not implement it for that vendor.',
  no_key: 'The credential is not deployed. It is an environment value, never a config row.',
  disabled: 'The vendor is switched off in Integrations (the provider registry).',
};

/** Config keys typed against the catalogue, for the two exported lists above. */
export type AiConsoleKey = ConfigKey;
export type AiConsoleFlag = FlagKey;
export type AiConsoleGrant = FeatureKey;

/*
 * ---------------------------------------------------------------------------
 * The usage window
 * ---------------------------------------------------------------------------
 *
 * Here rather than in `lib/server/ai.ts` for one reason: that module is
 * `server-only`, and a rule nothing can import is a rule nothing can test. The
 * two functions below are pure and take `now` as a parameter, which is what
 * makes `test/unit/ai-consoles.test.ts` able to assert a leap day and a
 * backwards window without touching the clock (P54's rule for the occupancy
 * figure, and the same reason).
 */

export interface UsageWindow {
  readonly from: string;
  readonly to: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

/**
 * The window a screen shows when nobody has chosen one: the last 30 UTC days,
 * ending today.
 *
 * `now` is a parameter so the unit test does not depend on the clock — the
 * rule P54 wrote for the occupancy figure, for the same reason.
 */
export function defaultWindow(now: Date = new Date()): UsageWindow {
  const to = dayOf(now);
  const from = dayOf(new Date(now.getTime() - 29 * 24 * 60 * 60 * 1_000));
  return { from, to };
}

/**
 * A hand-edited query narrows to the default rather than reaching the API to
 * be refused — `toStatus`' posture on the Q&A queue.
 */
export function windowFrom(
  params: { readonly from?: string | undefined; readonly to?: string | undefined },
  now: Date = new Date(),
): UsageWindow {
  const fallback = defaultWindow(now);
  const from = params.from !== undefined && DAY.test(params.from) ? params.from : fallback.from;
  const to = params.to !== undefined && DAY.test(params.to) ? params.to : fallback.to;
  // A window whose ends are the wrong way round would answer nothing at all
  // and read as "no AI calls have ever been made", which is the one thing a
  // cost dashboard must never say by accident.
  return from <= to ? { from, to } : fallback;
}

function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}
