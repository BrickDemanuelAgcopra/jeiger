/**
 * TASK-251 (PRD §12 q1479) — the web's half of the occasion forms. The shaping
 * rules live in `@jeiger/contracts` (`event-occasion-form.ts`), shared with the
 * phone; this adds the `FormData` reader a Server Action needs.
 */

import type { OccasionFormValue, GameDetails, PartyDetails } from '@jeiger/contracts';

export {
  gameDetailsFromForm,
  occasionDetailsFromForm,
  occasionFieldPath,
  partyDetailsFromForm,
  type OccasionFormValue,
} from '@jeiger/contracts';

/** Read a `FormData` as {@link OccasionFormValue}: trimmed, blank as absent. */
export function formValues(form: FormData): OccasionFormValue {
  return (name) => {
    const value = form.get(name);
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed.length === 0 ? undefined : trimmed;
  };
}

/** A saved party or game, as the edit form's starting values. */
export type OccasionInitial =
  | { readonly occasion: 'party'; readonly details: PartyDetails }
  | { readonly occasion: 'game'; readonly details: GameDetails };
