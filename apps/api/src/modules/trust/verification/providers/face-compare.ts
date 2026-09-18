/**
 * "Is this selfie the person in these photos?" — feature map §30's "auto
 * compare" and "AI config" (P70 · `VER-1`; ADR-078).
 *
 * A port with one adapter, `none`, and that is the honest shape of what the
 * documents say: they ask for an automatic comparison and name no vendor, and
 * `AI_ENGINE` (P27) runs prompts, not biometric comparisons — a face match is
 * a different product with a different data-processing agreement. So the
 * extension point is this interface, `verification.face_compare_provider`
 * selects the adapter, and until a vendor is chosen (PRD §12 q408) every selfie
 * is compared by a person. `photoCompareDecision` turns `available: false`
 * into the review queue, so nothing waits on a vendor that does not exist.
 *
 * An adapter receives **media ids**, never bytes or URLs: a vendor adapter
 * reads the originals through the media module itself, so no URL to a
 * biometric image is ever minted for a third party by this module.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { FaceCompareProvider, FaceCompareResult } from '@jeiger/contracts';

import { ConfigStore } from '../../../config/config-store.service.js';

export interface FaceCompareInput {
  readonly selfieMediaId: string;
  /** The profile's own photos — what the selfie is compared against. */
  readonly profileMediaIds: readonly string[];
}

export interface FaceCompareAdapter {
  readonly name: FaceCompareProvider;
  compare(input: FaceCompareInput): Promise<FaceCompareResult>;
}

/** The shipped adapter: nothing is compared automatically. */
export class NoFaceCompare implements FaceCompareAdapter {
  readonly name = 'none' as const;

  async compare(): Promise<FaceCompareResult> {
    return { available: false };
  }
}

@Injectable()
export class FaceCompareService {
  private readonly logger = new Logger(FaceCompareService.name);
  private readonly adapters = new Map<FaceCompareProvider, FaceCompareAdapter>([
    ['none', new NoFaceCompare()],
  ]);

  constructor(private readonly config: ConfigStore) {}

  /** The configured adapter's name, stored on the attempt as `provider`. */
  async providerName(): Promise<FaceCompareProvider> {
    try {
      return await this.config.get('verification.face_compare_provider');
    } catch (error) {
      this.logger.error(
        `could not read verification.face_compare_provider; comparing by hand: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return 'none';
    }
  }

  /**
   * Compare. A vendor that throws is `available: false` — a person decides —
   * never a rejection: an outage must not become an accusation.
   */
  async compare(
    provider: FaceCompareProvider,
    input: FaceCompareInput,
  ): Promise<FaceCompareResult> {
    const adapter = this.adapters.get(provider) ?? this.adapters.get('none');
    if (adapter === undefined) return { available: false };
    try {
      return await adapter.compare(input);
    } catch (error) {
      this.logger.error(
        `face compare (${provider}) failed for selfie ${input.selfieMediaId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return { available: false };
    }
  }
}
