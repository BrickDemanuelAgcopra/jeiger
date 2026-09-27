/**
 * What a screen shows when the API said no (P72's shape, P73's phone twin;
 * extracted from `dating.ts` at P84f).
 *
 * It was born in `dating.ts` because dating is where the phone first had a
 * dozen gated routes, and by P84f four screens outside dating — verification,
 * Share Date, the chat composer's extras and now the AI panels — were importing
 * their refusal handling from a module about matches. The definitions moved
 * here; `dating.ts` re-exports them, so nothing that already imports them had
 * to change.
 *
 * ## A refusal is a section, not an error
 *
 * A read the API refuses on the `can()` pipeline comes back as a `Refused`
 * carrying the **step** (`mode`, `flag`, `plan`…), so a screen can say "turn
 * Date Mode on" or draw the upgrade notice. A 404/400 is `null` — the section
 * is missing. Anything else is thrown. Writes throw, and `refusalOf` turns one
 * into the same `{ code, message, resetsAt }` a screen branches on — on the
 * step, never on the wording.
 */

import { dateModeRequirementOf, resetsAtOf, type DateModeRequirement } from '@jeiger/contracts';

import { ApiError, NetworkError } from './client';

/** A read the API refused on the `can()` pipeline or a feature's own rule. */
export interface Refused {
  readonly refused: true;
  readonly status: number;
  /** `can()`'s step (`mode`, `flag`, `plan`…) or the rule's own reason. */
  readonly reason: string | undefined;
  readonly message: string;
  /** What a `mode` refusal needs besides the switch (PRD §12 q453). */
  readonly requires?: DateModeRequirement | undefined;
}

export type Read<T> = T | Refused | null;

export function isRefused<T>(value: Read<T>): value is Refused {
  return typeof value === 'object' && value !== null && 'refused' in value;
}

/** What a failed write tells a screen: the step or rule reason, the sentence, a quota's reset. */
export interface Refusal {
  /** `can()`'s step, the rule's own reason, or the envelope code. */
  readonly code: string;
  readonly message: string;
  readonly resetsAt: string | undefined;
  /** What a `mode` refusal needs besides the switch (PRD §12 q453). */
  readonly requires?: DateModeRequirement | undefined;
}

export function refusalOf(caught: unknown, fallback: string): Refusal {
  if (caught instanceof ApiError) {
    return {
      code: caught.denyReason ?? caught.code,
      message: caught.message.length > 0 ? caught.message : fallback,
      resetsAt: resetsAtOf(caught.envelope.details),
      requires: dateModeRequirementOf(caught.envelope.details),
    };
  }
  if (caught instanceof NetworkError) {
    return { code: 'network', message: caught.message, resetsAt: undefined };
  }
  return { code: 'unknown', message: fallback, resetsAt: undefined };
}
