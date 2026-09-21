/**
 * How a surface *says* what an AI feature answered (P84e's rules, moved here
 * by P84f · TASK-084f, `AI-1`, `EVT-3`, `PROF-4`, `HOME-5`).
 *
 * Born inline in `apps/web`'s `gift-ideas.tsx`, `ai-insights.tsx` and
 * `ai-planner.tsx`, and moved here when the phone needed the same answers.
 * The bar is P56's: **could a second copy decide differently?** Both of these
 * could.
 *
 * ## Which refusals get a sentence of their own
 *
 * `can()` denies at one of PDD §6's steps, and only some of them are worth
 * wording per step: `plan` is something the reader can act on, `flag` and
 * `geo` mean "not here", `mode` means "switch it on". `role` and `quota` are
 * not — a quota refusal already carries its own reset and a role refusal is
 * not a sentence a consumer surface writes — so they fall through to whatever
 * the API said. `stepOf` was written twice, verbatim, in two components of one
 * app; a third copy on the phone is how "the web says *part of a paid plan*
 * while the phone says *not available here*" about one refusal starts.
 *
 * ## Whether an answer has anything in it
 *
 * Each AI answer carries `available` **and** its content, and the two are not
 * the same question: `PhotoInsights` is worth showing when it picked a best
 * photo *or* wrote a note, `ProfileGuidance` only when there is a tip. A
 * surface that got this wrong would draw an empty panel where the other says
 * "no suggestions", which is a visible disagreement about whether the platform
 * has anything to say about somebody.
 *
 * Nothing here decides what a model decided, and nothing here is copy: a
 * caller maps the returned step to its own catalogue's sentence.
 */

import type { GiftSuggestions } from './gift-ai.js';
import type { PhotoInsights, ProfileGuidance } from './profile-ai.js';

/**
 * The `can()` steps an AI surface words for itself.
 *
 * A closed list, in the order a reader can act on them: `plan` is a purchase,
 * `mode` is a switch, `flag` and `geo` are "not here". Deliberately **not**
 * every member of `DENY_REASONS` — see the module note.
 */
export const AI_DENIAL_STEPS = ['plan', 'mode', 'flag', 'geo'] as const;
export type AiDenialStep = (typeof AI_DENIAL_STEPS)[number];

const STEPS: ReadonlySet<string> = new Set(AI_DENIAL_STEPS);

/**
 * The step to word this refusal by, or `undefined` when there is no sentence
 * for it and the API's own words should be shown instead.
 */
export function aiDenialStep(code: string | undefined): AiDenialStep | undefined {
  return code !== undefined && STEPS.has(code) ? (code as AiDenialStep) : undefined;
}

/** Whether gift suggestions are worth drawing rather than saying there are none. */
export function hasGiftIdeas(answer: GiftSuggestions): boolean {
  return answer.available && answer.items.length > 0;
}

/** Whether profile guidance said anything. */
export function hasProfileGuidance(answer: ProfileGuidance): boolean {
  return answer.available && answer.tips.length > 0;
}

/**
 * Whether the photo answer said anything.
 *
 * `best` and `notes` fail independently — a model that picked no resolvable
 * photograph may still have written something useful about each one — so
 * either half alone is an answer worth showing.
 */
export function hasPhotoInsights(answer: PhotoInsights): boolean {
  return answer.available && (answer.best !== null || answer.notes.length > 0);
}
