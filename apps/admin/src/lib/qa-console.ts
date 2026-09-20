/**
 * What Content ▸ Q&A explains rather than edits (`QA-1`, feature map §20, §40;
 * P83d · TASK-083d).
 *
 * `lib/dating-consoles.ts`'s shape, for one console: `satisfies` makes a
 * misspelt key a compile error, and a unit test sweeps the same lists against
 * the shipped catalogues so a key that is renamed or dropped fails here rather
 * than rendering an empty panel.
 *
 * Every value behind Q&A is a `qa.*` config row or a feature flag, and both
 * have an audited editor already — `/admin/config` and `/admin/flags`. A second
 * editor on this page would be a second place the same value is written from,
 * which is the thing `GET /admin/qa/settings` says in its own description by
 * answering `editors` and offering no write.
 *
 * `grants` is empty and that is a fact worth keeping visible: feature map §29's
 * entitlement matrix sells no Q&A tier, which is why `FEATURE_KEYS` contains no
 * Q&A key and why the API gates nothing here with `@Requires()`. A key invented
 * for it would refuse **every** account at `can()`'s `plan` step rather than
 * gating anything (the q543 trap, which P83a recorded as q557).
 */

import type { ConfigKey, FeatureKey, FlagKey } from '@jeiger/contracts';

export interface ConsoleRules {
  /** Shown read-only through the one config editor, in this order. */
  readonly keys: readonly ConfigKey[];
  /** Read-only with their targeting; edited at System ▸ Feature Flags. */
  readonly flags: readonly FlagKey[];
  /** Named, not priced here. Empty for Q&A — §29 sells no tier of it. */
  readonly grants: readonly FeatureKey[];
}

export const QA_CONSOLE = {
  keys: [
    'qa.enabled_categories',
    'qa.limits',
    'qa.rag_prompt_key',
    'qa.rag_timeout_ms',
    'qa.rag_grounding',
  ],
  flags: ['business_qa', 'ai_business_qa'],
  grants: [],
} as const satisfies ConsoleRules;

/** Where a rule this page explains is actually edited. `RULE_EDITORS`' shape. */
export const QA_RULE_EDITORS = {
  flags: '/system/feature-flags',
  config: '/system/global-settings',
  prompts: '/ai/models-prompts',
} as const;

/**
 * What a removal can have been, for the URL it comes back on.
 *
 * Here rather than beside the action that produces it, because a `'use server'`
 * module may export **only async functions** — Next makes every export a
 * callable endpoint, and a `const` among them makes it report no exports at
 * all. `lib/maintenance.ts` records the same rule.
 */
export const QA_DECISION_OUTCOMES = ['removed', 'already-removed'] as const;
export type QaDecisionOutcome = (typeof QA_DECISION_OUTCOMES)[number];
