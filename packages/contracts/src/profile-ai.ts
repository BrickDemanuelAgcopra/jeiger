/**
 * What a model is allowed to answer about somebody's own profile
 * (P84c · `AI-1`, `PROF-4`; feature map §2's "Best Photo / AI Photo Feedback /
 * AI Profile Guidance" row and §33; ADR-098).
 *
 * ## The family this belongs to
 *
 * P84a's three features are a person waiting on a form and P84b's five are text
 * that is already on a page. These two are P84a's shape — somebody presses a
 * button and waits — with one thing none of the seven before them had: the
 * subject is **the person asking**. So the privacy argument runs the other way
 * round from `gift-ai.ts`, where the whole care was that the recipient did not
 * ask. Here the reader is the subject, which is what makes it defensible to
 * send their bio and their photographs to a vendor at all, and it is also why
 * the caller sends *their own* material and never a viewer's reading of it.
 *
 * It does not extend to everything they wrote. `SENSITIVE_PROFILE_FIELD_KEYS`
 * — ethnicity, orientation, religion, political views — are values a profile
 * hides by default in the deployment's own jurisdictions, and "advise me on my
 * profile" is not consent to send them somewhere else. So the guidance prompt
 * is offered field **keys** and whether they are answered, never the answers.
 *
 * ## Both pick from a list
 *
 * ADR-096 §4, for the third time. Guidance is about an **area**, and the areas
 * are the completion engine's own elements (`bio`, `photo`, `field.<key>`),
 * which are words a model reproduces exactly. Photo feedback is about an
 * **image**, tagged `I1`…`In` by `imageTag` in the order the images were sent.
 * A tag that was not offered is dropped; an answer with nothing left is not an
 * answer.
 *
 * The **label** a surface renders beside a tip is the platform's own name for
 * that area, never the model's wording of it — P84b's `products.name` rule. A
 * tip headed "Your Bio Blurb" over a field the profile form calls "Bio" is a
 * screen that reads as two products.
 *
 * ## Neither one writes anything
 *
 * ADR-096 §6. Best Photo answers *which* photo, and the owner reorders their
 * own gallery through the route that already has the rules; there is no
 * "primary photo" column for a model to set, and inventing one so that a
 * suggestion could apply itself would make a machine's opinion the profile's
 * state. `available: false` is every failure, because `photo.insights` is a
 * **boolean** capability — `RequiresGuard` spends nothing, so there is no
 * receipt a throw would have to hand back (the `gift.send` arrangement, and the
 * opposite of `event.ai_generate`'s).
 */

import { z } from 'zod';

import { AI_REASON_MAX, type AiCandidate } from './ai-candidates.js';
import { IdSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Profile guidance
 * ---------------------------------------------------------------------------
 */

/** Most tips one answer may survive into. */
export const PROFILE_GUIDANCE_TIP_MAX = 6;

/** One piece of advice, resolved to an area the profile actually has. */
export const ProfileGuidanceTipSchema = z
  .object({
    /** A completion element key: `bio`, `photo`, `field.interests`… */
    area: z.string().min(1),
    /** The platform's name for that area. Never the model's wording of it. */
    label: z.string().min(1),
    text: z.string().min(1).max(AI_REASON_MAX),
  })
  .strict();
export type ProfileGuidanceTip = z.infer<typeof ProfileGuidanceTipSchema>;

/** What `POST /me/profile/ai-guidance` answers. */
export const ProfileGuidanceSchema = z
  .object({
    available: z.boolean(),
    tips: z.array(ProfileGuidanceTipSchema).max(PROFILE_GUIDANCE_TIP_MAX),
  })
  .strict();
export type ProfileGuidance = z.infer<typeof ProfileGuidanceSchema>;

/** Every refusal answers with this. */
export const PROFILE_GUIDANCE_UNAVAILABLE: ProfileGuidance = { available: false, tips: [] };

/** What a guidance tag stands for once it resolves. */
export interface ProfileGuidanceArea {
  readonly area: string;
  readonly label: string;
}

/** What the model is asked to return. Non-strict: a model adds fields. */
const GuidanceOutputSchema = z.object({
  tips: z.array(z.object({ area: z.string(), text: z.string() })),
});

/**
 * Turn a completion into tips, or into `null`.
 *
 * `null` for text that is not JSON, JSON of the wrong shape, and an answer
 * every one of whose areas was invented. One unknown area among known ones
 * loses that tip rather than the answer — `parseGiftSuggestions`' rule, and the
 * reason is the same: a model that said three useful things about three real
 * parts of a profile said three useful things.
 *
 * The model's order is kept: it was asked what to do first.
 */
export function parseProfileGuidance(
  text: string,
  areas: readonly AiCandidate<ProfileGuidanceArea>[],
): ProfileGuidanceTip[] | null {
  const parsed = readJson(text, GuidanceOutputSchema);
  if (parsed === null) return null;

  const lookup = byTag(areas);
  const seen = new Set<string>();
  const tips: ProfileGuidanceTip[] = [];

  for (const row of parsed.tips) {
    const tag = normalise(row.area);
    const area = lookup.get(tag);
    if (area === undefined || seen.has(tag)) continue;

    const advice = row.text.trim();
    // Nothing is truncated: advice cut mid-sentence goes out under the model's
    // name, which is P84a's rule and P84b's.
    if (advice.length === 0 || advice.length > AI_REASON_MAX) continue;

    seen.add(tag);
    tips.push({ area: area.area, label: area.label, text: advice });
    if (tips.length >= PROFILE_GUIDANCE_TIP_MAX) break;
  }

  return tips.length === 0 ? null : tips;
}

/*
 * ---------------------------------------------------------------------------
 * Photo feedback and Best Photo
 * ---------------------------------------------------------------------------
 */

/** Most per-photo notes one answer may survive into. */
export const PHOTO_NOTE_MAX = 8;

/** The one photo the model picked, and why. */
export const BestPhotoSchema = z
  .object({ mediaId: IdSchema, why: z.string().min(1).max(AI_REASON_MAX) })
  .strict();
export type BestPhoto = z.infer<typeof BestPhotoSchema>;

/** What the model said about one photo. */
export const PhotoNoteSchema = z
  .object({ mediaId: IdSchema, text: z.string().min(1).max(AI_REASON_MAX) })
  .strict();
export type PhotoNote = z.infer<typeof PhotoNoteSchema>;

/** What `POST /me/profile/ai-photo-insights` answers. */
export const PhotoInsightsSchema = z
  .object({
    available: z.boolean(),
    /**
     * `PROF-4`'s "Best Photo". Null where the model picked nothing resolvable —
     * which is a real outcome, because the notes can still be worth reading.
     */
    best: BestPhotoSchema.nullable(),
    notes: z.array(PhotoNoteSchema).max(PHOTO_NOTE_MAX),
  })
  .strict();
export type PhotoInsights = z.infer<typeof PhotoInsightsSchema>;

/** Every refusal answers with this. */
export const PHOTO_INSIGHTS_UNAVAILABLE: PhotoInsights = {
  available: false,
  best: null,
  notes: [],
};

/** What a photo tag stands for once it resolves. */
export interface PhotoCandidate {
  readonly mediaId: string;
}

/** What the model is asked to return. Non-strict: a model adds fields. */
const PhotoOutputSchema = z.object({
  best: z.string().nullish(),
  why: z.string().nullish(),
  notes: z.array(z.object({ photo: z.string(), text: z.string() })).optional(),
});

/**
 * Turn a completion into photo insights, or into `null`.
 *
 * `null` for text that is not JSON, JSON of the wrong shape, and an answer with
 * **neither** a resolvable best photo **nor** a surviving note — the two halves
 * fail independently, the way a business digest's three parts do, because a
 * model that ranked the photos usefully and wrote no notes still ranked them.
 *
 * A `best` without a `why` is dropped rather than shown. "This one" is not
 * feedback, and `PROF-4` sells the feedback.
 */
export function parsePhotoInsights(
  text: string,
  photos: readonly AiCandidate<PhotoCandidate>[],
): { best: BestPhoto | null; notes: PhotoNote[] } | null {
  const parsed = readJson(text, PhotoOutputSchema);
  if (parsed === null) return null;

  const lookup = byTag(photos);

  const bestPhoto = lookup.get(normalise(parsed.best ?? ''));
  const why = (parsed.why ?? '').trim();
  const best: BestPhoto | null =
    bestPhoto === undefined || why.length === 0 || why.length > AI_REASON_MAX
      ? null
      : { mediaId: bestPhoto.mediaId, why };

  const seen = new Set<string>();
  const notes: PhotoNote[] = [];
  for (const row of parsed.notes ?? []) {
    const tag = normalise(row.photo);
    const photo = lookup.get(tag);
    if (photo === undefined || seen.has(tag)) continue;

    const note = row.text.trim();
    if (note.length === 0 || note.length > AI_REASON_MAX) continue;

    seen.add(tag);
    notes.push({ mediaId: photo.mediaId, text: note });
    if (notes.length >= PHOTO_NOTE_MAX) break;
  }

  return best === null && notes.length === 0 ? null : { best, notes };
}

/*
 * ---------------------------------------------------------------------------
 * Shared
 * ---------------------------------------------------------------------------
 */

/**
 * The JSON object in a completion, parsed against `schema`, or `null`.
 *
 * The slice between the first `{` and the last `}` — a model that prefixed
 * "Sure, here you go:" still answered, and one that answered in prose did not.
 * Copied in shape from `parseGiftSuggestions`; it is four lines and a shared
 * helper in `ai-candidates.ts` would give that leaf a dependency on zod.
 */
function readJson<T extends z.ZodType>(text: string, schema: T): z.infer<T> | null {
  let json: unknown;
  try {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end < start) return null;
    json = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }

  const parsed = schema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

const normalise = (value: string): string => value.trim().toUpperCase();

function byTag<T>(candidates: readonly AiCandidate<T>[]): Map<string, T> {
  return new Map(candidates.map((candidate) => [normalise(candidate.tag), candidate.value]));
}
