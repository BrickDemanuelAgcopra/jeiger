/**
 * The **deterministic half** of the moderation pipeline (`MED-1`).
 *
 * Until P85a this was the whole of it. It is now the first stage of
 * `MediaDetectorPass`, which runs it and only asks a model if it answered
 * `approved` — exactly the outcome this header predicted: these rules "would
 * still be worth running after P85 lands, because a model is not the right tool
 * for 'this is the file we banned last week'".
 *
 * It is still bound as a provider in its own right, and it still decides alone
 * on a deployment with no detectors configured, which is the shipped state.
 *
 * Two rules, and both are things a detector cannot do:
 *
 *  1. **A re-upload of rejected content is rejected.** Keyed on the sha-256 of
 *     the uploaded bytes, so it survives a rename, a different owner and a
 *     different account. It does *not* survive a re-encode, which is the honest
 *     limit of a hash — and is exactly the gap P85a's `stolen_photo` signal
 *     closes, with a dHash that does survive one.
 *  2. **`moderation.media_review_required` holds everything.** The switch a
 *     deployment throws when it wants a human in front of every photo.
 *
 * Everything else is approved, and that remains a decision rather than an
 * omission. With no detectors configured — which is what every one of P85a's
 * thresholds shipping unset means — the alternative is a queue that every
 * upload enters and that nobody has the staff to drain, which is a product that
 * does not work rather than a product that is safe. The moderation console
 * still sees and can reject anything, and a report still routes to Trust &
 * Safety.
 */

import { Inject, Injectable } from '@nestjs/common';
import type { ModerationSignal } from '@jeiger/contracts';

import { ConfigStore } from '../../../config/config-store.service.js';
import type { ModerationOutcome, ModerationPipeline, ModerationSubject } from '../media.types.js';

/** Signal keys this pass emits. Open by contract; closed in practice, here. */
export const RULE_SIGNALS = {
  previouslyRejected: 'hash.previously_rejected',
  reviewRequired: 'policy.review_required',
} as const;

/**
 * "Have we rejected these exact bytes before?"
 *
 * A port rather than the store itself, so this class can be unit-tested without
 * a database and so the lookup stays one question — a pipeline that could query
 * `media` freely would end up deciding from the uploader's history, which is a
 * product rule nobody has written.
 */
export interface RejectedHashLookup {
  hasRejected(contentHash: string): Promise<boolean>;
}

export const REJECTED_HASH_LOOKUP = Symbol('REJECTED_HASH_LOOKUP');

@Injectable()
export class RulesOnlyModerationPass implements ModerationPipeline {
  readonly name = 'rules-only';

  constructor(
    private readonly config: ConfigStore,
    @Inject(REJECTED_HASH_LOOKUP) private readonly rejected: RejectedHashLookup,
  ) {}

  async run(subject: ModerationSubject): Promise<ModerationOutcome> {
    const signals: ModerationSignal[] = [];

    if (await this.rejected.hasRejected(subject.contentHash)) {
      signals.push({
        key: RULE_SIGNALS.previouslyRejected,
        detail: 'These exact bytes were rejected on an earlier upload.',
      });
      return { status: 'rejected', signals };
    }

    if (await this.config.get('moderation.media_review_required')) {
      signals.push({
        key: RULE_SIGNALS.reviewRequired,
        detail: 'moderation.media_review_required is on, so every item waits for a moderator.',
      });
      return { status: 'pending', signals };
    }

    return { status: 'approved', signals };
  }
}
