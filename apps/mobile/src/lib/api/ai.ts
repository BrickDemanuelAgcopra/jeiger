/**
 * The five AI asks, as the phone makes them (P84f · TASK-084f; `AI-1`,
 * `EVT-3`, `PROF-4`, `HOME-5`; the web twins are `actions/{event,gift,
 * profile}.actions.ts`).
 *
 * ## Every one of them is a button, and that is the whole design
 *
 * All five call a model **synchronously**, and the photo one sends pixels,
 * billed per image. A screen that read any of them while rendering would bill
 * a vendor once for every visit to a profile — a cost nobody decided (PRD §12
 * q601). So nothing here is wired to a focus effect, and none of these
 * functions is safe to put in `useDatingRead`'s shape.
 *
 * ## Two postures, because §29 sells two kinds of cell
 *
 * `event.ai_generate` is a **quota**: `RequiresGuard` spends a generation
 * before the model is asked and only a *throw* hands it back, so the two event
 * routes answer a draft/plan or a 503 `ai_unavailable` and there is no
 * `available: false` to render. `gift.send` and `photo.insights` are
 * **booleans**: nothing is spent, so every way a model can fail to help — off,
 * no registered prompt, refused, too slow, an unusable completion — collapses
 * into the one empty answer the contracts ship (`GIFT_SUGGESTIONS_UNAVAILABLE`
 * and friends), which is also what an unparseable body becomes.
 *
 * **A 403 is never collapsed into that**, in either posture. `can()` saying no
 * is a different thing from the platform having nothing to say, and telling
 * somebody "no gift ideas for your friend" when what happened is that their
 * account does not carry the capability would be a lie about the friend. It
 * comes back as a thrown `ApiError`, which `refusalOf` turns into the step a
 * screen words itself through `aiDenialStep`.
 */

import {
  EventAiDraftSchema,
  EventPlanSuggestionSchema,
  GiftSuggestionsSchema,
  GIFT_SUGGESTIONS_UNAVAILABLE,
  PhotoInsightsSchema,
  PHOTO_INSIGHTS_UNAVAILABLE,
  ProfileGuidanceSchema,
  PROFILE_GUIDANCE_UNAVAILABLE,
  type EventAiDraft,
  type EventPlanSuggestion,
  type GiftSuggestions,
  type PhotoInsights,
  type ProfileGuidance,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { api, ApiError, query, type ApiRequest } from './client';

/** The longest prompt either event route accepts; the DTO refuses more. */
export const AI_PROMPT_MAX = 2_000;

/* ------------------------------------------------------- the quota posture */

/**
 * `POST /events/ai-generate` — `EVT-3`'s drafted title and description.
 *
 * Throws on every refusal, including the 503: the generation the guard spent
 * has already been handed back, and there is nothing to render in its place.
 */
export async function generateEventDraft(prompt: string): Promise<EventAiDraft> {
  return api({ method: 'POST', path: '/events/ai-generate', body: { prompt } }, EventAiDraftSchema);
}

/**
 * `POST /events/:eventId/ai-plan` — feature map §33's planner.
 *
 * An empty box is **no extra instruction** rather than an empty one: the event
 * itself is the input, and the DTO takes `prompt` as optional.
 */
export async function suggestEventPlan(
  eventId: string,
  prompt: string,
): Promise<EventPlanSuggestion> {
  const trimmed = prompt.trim();
  return api(
    {
      method: 'POST',
      path: `/events/${encodeURIComponent(eventId)}/ai-plan`,
      body: trimmed.length === 0 ? {} : { prompt: trimmed },
    },
    EventPlanSuggestionSchema,
  );
}

/* ----------------------------------------------------- the boolean posture */

/** `GET /gifts/suggestions?recipientUserId=…` — feature map §33's gift ideas. */
export async function giftSuggestions(recipientUserId: string): Promise<GiftSuggestions> {
  return ask(
    { path: `/gifts/suggestions${query({ recipientUserId })}` },
    GiftSuggestionsSchema,
    GIFT_SUGGESTIONS_UNAVAILABLE,
  );
}

/** `POST /me/profile/ai-guidance` — `PROF-4`'s advice about your own profile. */
export async function profileGuidance(): Promise<ProfileGuidance> {
  return ask(
    { method: 'POST', path: '/me/profile/ai-guidance' },
    ProfileGuidanceSchema,
    PROFILE_GUIDANCE_UNAVAILABLE,
  );
}

/** `POST /me/profile/ai-photo-insights` — `PROF-4`'s photo feedback and Best Photo. */
export async function photoInsights(): Promise<PhotoInsights> {
  return ask(
    { method: 'POST', path: '/me/profile/ai-photo-insights' },
    PhotoInsightsSchema,
    PHOTO_INSIGHTS_UNAVAILABLE,
  );
}

/**
 * One boolean-gated ask: the answer, or the catalogued empty one.
 *
 * A 503 and a body this build does not recognise are the same outcome — the
 * platform has nothing to say — and neither is worth an error screen for a
 * feature that is decoration. Everything else is rethrown, so a refusal keeps
 * its step and a network failure keeps its sentence.
 */
async function ask<T>(request: ApiRequest, schema: z.ZodType<T>, unavailable: T): Promise<T> {
  try {
    return await api(request, schema);
  } catch (caught) {
    if (caught instanceof ApiError && (caught.status === 503 || isUnreadable(caught))) {
      return unavailable;
    }
    throw caught;
  }
}

/**
 * A 2xx whose body this build could not parse.
 *
 * `fetchJson` reports a schema mismatch as an `ApiError` carrying the
 * **response's own** status and `internal_error`, which is how "the server sent
 * something this version of the app cannot read" is told apart from a real 500.
 *
 * It becomes the empty answer rather than a red screen, which is the one place
 * these three routes depart from P56's "a bad shape is an error": all of this
 * is decoration, the empty answer is a sentence the reader can understand, and
 * an error screen over a panel nobody asked to be filled is worse than the
 * feature simply having nothing to say.
 */
function isUnreadable(error: ApiError): boolean {
  return error.status < 400 && error.code === 'internal_error';
}
