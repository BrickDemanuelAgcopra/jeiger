import type { RpsHandKind } from '@jeiger/contracts';
import { RpsCharacter } from './RpsCharacter';

export interface MechGlyphProps {
  kind: RpsHandKind;
  size?: number;
  /**
   * The winning hand: the character laughs.
   *
   * Used to mark the *winning* hand in a result — and the caller decides which
   * that is by reading `lastCycleResult.outcome`, never by comparing the two
   * picks. See `RpsResultSheet`.
   */
  lit?: boolean;
  testID?: string;
}

/**
 * A hand signal as a glyph — the result clash, the "how it works" list, a
 * history row's per-cycle chips, the waiting-room orbit.
 *
 * Since TASK-155 (PRD §12 q1251) it draws the arena's cartoon character
 * (`RpsCharacter`) rather than the machined plate it started as, so every hand
 * on the phone is the same hand as on the web. The name and props are kept for
 * the callers; a lit glyph laughs, an unlit one smiles, and neither moves.
 *
 * **Decoration, and marked as such.** Every place it appears, the outcome is
 * also stated in words — "Scissors cut paper", "round to Ravi" — because a
 * laugh is not a message (WCAG 1.4.1). It is hidden from the accessibility
 * tree so a reader announces the sentence once, not twice.
 */
export function MechGlyph({ kind, size = 96, lit = true, testID }: MechGlyphProps) {
  return (
    <RpsCharacter kind={kind} size={size} mood={lit ? 'happy' : 'idle'} still testID={testID} />
  );
}
