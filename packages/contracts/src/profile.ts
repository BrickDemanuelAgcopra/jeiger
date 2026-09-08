/**
 * Profile vocabulary — for now, Date Mode alone (`AUTH-5`).
 *
 * PDD §5.2 puts `dating_enabled` on `profiles`, so the toggle is a profile
 * concept rather than an identity one even though its precondition (a verified
 * phone, `AUTH-2`) is identity's. P18 · TASK-018 adds the rest of the profile
 * shapes to this file — display name, bio, the field catalogue, completion %.
 *
 * **The "off" behaviour is data, not code.** PRD `AUTH-5` asks for a toggle
 * "with defined effect on matches and chats", and the P11 prompt names three
 * effects. Writing them as a config value rather than as `if (!datingEnabled)`
 * branches spread across the dating, match and messaging modules is what lets
 * product change "chats stay readable" to "chats are hidden" without a deploy —
 * and what makes the current answer readable in one place.
 */

import { z } from 'zod';
import { IsoDateTimeSchema } from './primitives.js';

/**
 * What turning Date Mode off actually does (config `dating.mode_off_effects`).
 *
 * Three of the four are stated by the P11 prompt: hidden from candidate
 * generation, match timers paused, chats remain readable. The fourth —
 * whether those readable chats can still be *written* to — is not stated
 * anywhere, and it has to have an answer before P67 builds the chat gate, so it
 * is catalogued with a working default of `false` (ADR-018, PRD §12
 * question 21). "Readable" reads as the deliberate opposite of "usable".
 */
export const DatingModeOffEffectsSchema = z
  .object({
    /** The profile is excluded from `people_index` candidate generation (`DATE-2`). */
    hiddenFromCandidates: z.boolean(),
    /** First-move and expiry timers stop counting while the mode is off (`DATE-4`). */
    pauseMatchTimers: z.boolean(),
    /** Existing conversations stay visible; nothing is deleted (`DATE-4`, `SOC-1`). */
    chatsReadable: z.boolean(),
    /** Whether a message can still be sent into those conversations. */
    chatsWritable: z.boolean(),
  })
  .strict();
export type DatingModeOffEffects = z.infer<typeof DatingModeOffEffectsSchema>;

/**
 * `GET /me/mode/dating` — the toggle's state and why it can or cannot move.
 *
 * `canEnable` and `blockedReason` are returned so the settings screen can
 * render "add a phone number to turn this on" without a failed request first.
 * The server still enforces it: the screen's copy and the 403 come from the
 * same rule.
 */
export const DatingModeResponseSchema = z
  .object({
    enabled: z.boolean(),
    canEnable: z.boolean(),
    /** `phone_unverified` today; P70 adds the region's selfie requirement. */
    blockedReason: z.enum(['phone_unverified']).nullable(),
    changedAt: IsoDateTimeSchema.nullable(),
    /** What is true right now for this user, so a client need not restate it. */
    offEffects: DatingModeOffEffectsSchema,
  })
  .strict();
export type DatingModeResponse = z.infer<typeof DatingModeResponseSchema>;

export const DatingModeUpdateRequestSchema = z.object({ enabled: z.boolean() }).strict();
export type DatingModeUpdateRequest = z.infer<typeof DatingModeUpdateRequestSchema>;

/**
 * The modes a `can()` decision can be gated on (PDD §6 step 3).
 *
 * Two values. It is an enum rather than a bare string because PDD §6's
 * `mode.eligible` covers more than Date Mode — "category venue-capable?" is the
 * other example it gives — and a closed set is what stops the second
 * contributor inventing a name the client has never heard of.
 *
 * `category` is that second example, contributed by `modules/taxonomy` (`TAX-4`)
 * as `category_feature_eligibility`. It is a *mode* in the same sense Date Mode
 * is: a property of the subject that decides whether a capability applies at
 * all, asked before the plan because "restaurants do not have a portfolio" is
 * not an upselling opportunity.
 */
export const USER_MODES = ['dating', 'category'] as const;
export const UserModeSchema = z.enum(USER_MODES);
export type UserMode = z.infer<typeof UserModeSchema>;
