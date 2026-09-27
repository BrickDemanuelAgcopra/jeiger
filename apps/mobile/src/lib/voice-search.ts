/**
 * What a spoken search does to the Search tab's state (`SRCH-2`, feature map §5
 * row 3; TASK-094g — the phone twin of the web's `voice-search.tsx` +
 * `pinInterpretation`).
 *
 * ## The interpretation is applied, not re-asked
 *
 * `POST /search/voice` answers the transcript **and** what it was understood
 * as, in one model round trip. So the search that follows sends the transcript
 * as `q` plus the interpreted filters explicitly — never the transcript with a
 * "please interpret" switch, which would pay for the parse twice.
 *
 * ## Explicit wins, and every chip comes off
 *
 * `interpretedFiltersToApply` is `@jeiger/contracts`' (the web writes the same
 * answer into its address bar): a filter the reader set in the sheet is never
 * replaced by a model's guess. Each applied field becomes an "Understood as"
 * chip, and removing one drops that filter and runs the search again — the
 * guess becomes an ordinary search the reader owns.
 */

import {
  interpretedFiltersToApply,
  type InterpretedField,
  type VoiceSearchResult,
} from '@jeiger/contracts';

import type { SearchInput } from './api/discovery';

/** The chips a voice search left on screen, and the model's own reading of the phrase. */
export interface InterpretedChips {
  readonly fields: readonly InterpretedField[];
  readonly inferred: readonly string[];
}

export interface VoiceSearchState {
  /** The transcript, which goes into the search field as typed text would. */
  readonly text: string;
  /** The filters to keep: the reader's own, plus what the model understood. */
  readonly filters: SearchInput;
  readonly chips: InterpretedChips;
}

/**
 * A transcript and its interpretation, over the filters already applied.
 * `null` when nothing was heard — silence transcribes to an empty string, which
 * is not a failure of anything, just nothing to search for.
 */
export function searchFromVoice(
  current: SearchInput,
  result: VoiceSearchResult,
): VoiceSearchState | null {
  const text = result.text.trim();
  if (text.length === 0) return null;

  const { q: _typed, cursor: _cursor, ...kept } = current;
  if (result.interpretation === null) {
    return { text, filters: kept, chips: { fields: [], inferred: [] } };
  }

  const applied = interpretedFiltersToApply(
    result.interpretation,
    (field) => kept[field] !== undefined,
  );
  return {
    text,
    filters: { ...kept, ...applied },
    chips: {
      fields: Object.keys(applied) as InterpretedField[],
      inferred: result.interpretation.inferred,
    },
  };
}

/** Take one chip off: its filter goes, and so does the chip. */
export function withoutInterpreted(
  filters: SearchInput,
  chips: InterpretedChips,
  field: InterpretedField,
): { readonly filters: SearchInput; readonly chips: InterpretedChips } {
  const { [field]: _removed, ...rest } = filters;
  return {
    filters: rest,
    chips: { fields: chips.fields.filter((each) => each !== field), inferred: chips.inferred },
  };
}

/**
 * The chips still true of the filters on screen — a chip whose filter the
 * reader has since cleared in the sheet is not drawn, so the row never claims
 * a filter that is no longer applied.
 */
export function visibleChips(
  filters: SearchInput,
  chips: InterpretedChips,
): readonly InterpretedField[] {
  return chips.fields.filter((field) => filters[field] !== undefined);
}

/** A list's length, or 1 for a scalar — the plural a chip's label takes. */
export function chipCount(filters: SearchInput, field: InterpretedField): number {
  const value = filters[field];
  return Array.isArray(value) ? value.length : 1;
}
