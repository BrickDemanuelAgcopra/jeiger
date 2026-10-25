import type { RpsHandKind } from '@jeiger/contracts';
import { cn } from '../lib/cn.js';
import { RpsCharacter } from './rps-character.js';

export interface MechGlyphProps {
  kind: RpsHandKind;
  size?: number;
  /**
   * The winning hand.
   *
   * Used to mark the *winning* hand in a result — and the caller decides which
   * that is by reading `lastCycleResult.outcome`, never by comparing the two
   * picks. See `RpsResultSheet`.
   */
  lit?: boolean;
  className?: string;
}

/**
 * A hand signal as a glyph — the result clash, the per-cycle chips in a
 * history row, the "how it works" list.
 *
 * Since TASK-154 (PRD §12 q1251) it draws the arena's cartoon character
 * (`RpsCharacter`) rather than the machined plate it started as, so every
 * hand on the web is the same hand. The name and props are kept for the
 * callers and for `packages/ui-native`'s twin; a lit glyph is the character
 * laughing, an unlit one smiling, and neither moves on its own.
 *
 * **Decoration, and marked as such.** Every place it appears, the outcome is
 * also stated in words, because a laugh is not a message (WCAG 1.4.1). So it
 * is `aria-hidden`: a reader announces the sentence once, not twice.
 */
export function MechGlyph({ kind, size = 96, lit = true, className }: MechGlyphProps) {
  return (
    <span
      data-slot="mech-glyph"
      aria-hidden
      className={cn('inline-grid shrink-0 place-items-center', className)}
      style={{ width: size, height: size }}
    >
      <RpsCharacter kind={kind} size={size} mood={lit ? 'happy' : 'idle'} still />
    </span>
  );
}
