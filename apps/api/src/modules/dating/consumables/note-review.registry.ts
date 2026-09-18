/**
 * The hook a Note passes before it is written — feature map §15's "Notes …
 * Review-Before-Send" (P68 · `DATE-5`; PRD `SOC-2`; ADR-076 §6).
 *
 * P71 built Review Before You Send (the AI safety model: warn / require edit /
 * block, thresholds in config, "runs before persist") and registers it here as
 * `'review_before_send'` (`visibility/visibility-contributors.ts`, over
 * social's `MESSAGE_REVIEW`); nothing here knows the model exists. A
 * registry rather than a port, for the P48 reason: a composition root without
 * the contributor still resolves.
 *
 * ## Semantics
 *
 * - **Nothing registered → allow.** Unlike social's `ConversationRulesRegistry`,
 *   which refuses a gated kind nobody governs, a Note has no lock to bypass:
 *   before P71 every message JEIGER carries is sent unreviewed, and refusing
 *   every Note until a model ships would be refusing a feature, not guarding
 *   one (PRD §12 q398).
 * - **Every contributor is asked; the strictest answer wins**: `block` over
 *   `require_edit` over `warn` over `allow`. A `warn` does not stop the Note —
 *   it is returned for the client to show *after* the fact is recorded, which
 *   is P71's decision to refine.
 * - **A contributor that throws refuses** (`block`): a safety model that is
 *   down must not wave text through — the fail-closed direction every other
 *   safety seam in this repository takes.
 *
 * The text is handed over and nothing else identifying: the sender and target
 * ids, so a model can apply per-person thresholds, and the anchor kind.
 */

import { Injectable, Logger } from '@nestjs/common';

export type NoteReviewOutcome = 'allow' | 'warn' | 'require_edit' | 'block';

export interface NoteReviewInput {
  readonly senderId: string;
  readonly targetId: string;
  readonly text: string;
  readonly anchorKind: 'photo' | 'prompt' | null;
  /** P71: the request's country, the region Review Before You Send's rules resolve at. */
  readonly country?: string | undefined;
}

export interface NoteReviewVerdict {
  readonly outcome: NoteReviewOutcome;
  /** What to tell the sender, when the outcome is not `allow`. */
  readonly message?: string | undefined;
}

export interface NoteReviewContributor {
  readonly name: string;
  review(input: NoteReviewInput): Promise<NoteReviewVerdict>;
}

const SEVERITY: Readonly<Record<NoteReviewOutcome, number>> = {
  allow: 0,
  warn: 1,
  require_edit: 2,
  block: 3,
};

@Injectable()
export class NoteReviewRegistry {
  private readonly logger = new Logger(NoteReviewRegistry.name);
  private readonly contributors = new Map<string, NoteReviewContributor>();

  register(contributor: NoteReviewContributor): void {
    if (this.contributors.has(contributor.name)) {
      throw new Error(
        `A Note review contributor named "${contributor.name}" is already registered.`,
      );
    }
    this.contributors.set(contributor.name, contributor);
    this.logger.log(`Registered Note review contributor "${contributor.name}"`);
  }

  async review(input: NoteReviewInput): Promise<NoteReviewVerdict> {
    let verdict: NoteReviewVerdict = { outcome: 'allow' };
    for (const contributor of this.contributors.values()) {
      let answer: NoteReviewVerdict;
      try {
        // oxlint-disable-next-line no-await-in-loop -- few contributors, and a block ends it
        answer = await contributor.review(input);
      } catch (error) {
        this.logger.warn(
          `Note review contributor "${contributor.name}" could not answer; the Note is refused: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
        return { outcome: 'block', message: 'This Note cannot be sent right now.' };
      }
      if (SEVERITY[answer.outcome] > SEVERITY[verdict.outcome]) verdict = answer;
      if (verdict.outcome === 'block') return verdict;
    }
    return verdict;
  }
}
