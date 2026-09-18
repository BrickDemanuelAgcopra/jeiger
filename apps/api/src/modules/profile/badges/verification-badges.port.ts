/**
 * `VERIFICATION_BADGES` — the verification half of a badge (`VER-1`, `PROF-5`;
 * feature map §30 "badge", "ID badge"; P70 · TASK-070; ADR-078).
 *
 * `badges.ts` catalogues `photo_verified` and `id_verified` as
 * `awardedBy: 'verification'` and says P70's review queue claims them. That
 * queue lives in `modules/trust`, and `user_badges` is this module's table, so
 * the badge is set through this port — `EARNED_BADGES`' shape, with one rule
 * turned round.
 *
 * **The latest verification decision is the badge.** `EARNED_BADGES` never
 * overrides an administrator, because a rule engine re-running tomorrow must
 * not undo a person's judgement. A verification is not a rule engine re-running:
 * each call is a *new* decision about a *new* attempt — a reviewer approving a
 * selfie, the provider approving a document, a Trust & Safety operator asking
 * for re-verification — and it is newer than whatever the badge console did
 * before it. So a grant here restores a badge an administrator revoked earlier,
 * and a revocation here takes off a badge an administrator granted by hand
 * (PRD §12 q410). The row records who decided (`grantedBy`/`revokedBy`: the
 * reviewer, or `null` for the provider) and why.
 *
 * Only a badge catalogued `awardedBy: 'verification'` can be set here.
 */

import type { BadgeKey } from '@jeiger/contracts';

export type VerificationBadgeOutcome = 'granted' | 'revoked' | 'unchanged';

export interface VerificationBadgesPort {
  setVerified(input: {
    readonly userId: string;
    readonly badgeKey: BadgeKey;
    readonly verified: boolean;
    readonly reason: string;
    /** The reviewer who decided, or `null` when the provider or a rule did. */
    readonly actorId: string | null;
  }): Promise<VerificationBadgeOutcome>;

  /** Does this account hold the badge right now? */
  holds(userId: string, badgeKey: BadgeKey): Promise<boolean>;
}

export const VERIFICATION_BADGES = Symbol.for('jeiger:profile:verification-badges');
