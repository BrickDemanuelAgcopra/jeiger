/**
 * Feature map §25 row 3's last words: "AI organization" (P82 · `PAGE-1`).
 *
 * **It proposes an order and never applies one.** A portfolio is a person's
 * account of their own work, and a model that silently rearranged it would be
 * editing somebody's portfolio. So this answers "here is an order you might
 * like" and `PortfolioService.reorder` — the organizer's own path — is the only
 * thing that writes a `position`.
 *
 * **With no prompt key it is never asked.** `business.portfolio_ai_prompt_key`
 * ships `null` and the method returns "unavailable" without touching
 * `AI_ENGINE`, so a fresh deployment sends no portfolio copy to a vendor. That
 * is the P71 posture — a capability whose setting ships unset is a capability
 * that is *never invoked*, not one that quietly uses a default — and it is the
 * honest state of a row §25 describes in two words and no document specifies
 * (PRD §12 q549).
 *
 * **Captions and titles go, photos do not.** This was written when `AI_ENGINE`
 * had no vision method; it has had one since P84c, and two callers since P85a,
 * so the omission is now a **decision** rather than a limit. It stands: this
 * service proposes an *order* for albums, which is a judgement about how a
 * business presents its work rather than about what is in the pictures, and
 * sending every photograph in a portfolio would be a per-image vendor bill
 * nobody has asked for. The model is shown the text a business wrote about its
 * own work and nothing else.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

import { AI_ENGINE, type AiCallContext, type AiEnginePort } from '../../ai/ai.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import type { AlbumWithItems } from './portfolio.service.js';

/** A proposed order, and whether a model produced it. */
export interface PortfolioOrganisation {
  /** Album ids in the order the model proposed. Empty when nothing answered. */
  readonly albumIds: readonly string[];
  readonly aiAvailable: boolean;
}

const UNAVAILABLE: PortfolioOrganisation = { albumIds: [], aiAvailable: false };

@Injectable()
export class PortfolioAiService {
  private readonly logger = new Logger(PortfolioAiService.name);

  constructor(
    private readonly config: ConfigStore,
    // The indexer has no `AiModule` and organises nothing.
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
  ) {}

  /**
   * Suggest an order for this listing's albums.
   *
   * Every failure — no prompt key, no engine, a refusal, a timeout, an answer
   * that is not a permutation of the albums it was shown — is `aiAvailable:
   * false` and an empty list. A partial or invented order would be worse than
   * none, because the console would offer it as a button.
   */
  async organise(
    albums: readonly AlbumWithItems[],
    context: AiCallContext,
  ): Promise<PortfolioOrganisation> {
    const promptKey = await this.config.get('business.portfolio_ai_prompt_key');
    if (promptKey === null || this.ai === null || albums.length === 0) return UNAVAILABLE;

    try {
      const result = await this.ai.run(
        promptKey,
        {
          albums: JSON.stringify(
            albums.map(({ album, items }) => ({
              id: album.id,
              title: album.title,
              description: album.description,
              photos: items.length,
              captions: items.map((item) => item.caption).filter((caption) => caption !== null),
            })),
          ),
        },
        context,
      );

      const proposed = this.parse(result.text);
      const known = new Set(albums.map(({ album }) => album.id));
      // A permutation or nothing: an order missing an album would hide it, and
      // one naming an id we did not send is a model that invented a row.
      const isPermutation =
        proposed.length === known.size &&
        proposed.every((id) => known.has(id)) &&
        new Set(proposed).size === proposed.length;

      if (!isPermutation) {
        this.logger.warn('the portfolio model answered something that is not an order; ignored');
        return UNAVAILABLE;
      }
      return { albumIds: proposed, aiAvailable: true };
    } catch (error) {
      this.logger.warn(
        'the portfolio model could not answer; no order proposed: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return UNAVAILABLE;
    }
  }

  /** A JSON array of ids, or nothing. Prose is not an order. */
  private parse(output: string): string[] {
    try {
      const parsed: unknown = JSON.parse(output);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((entry): entry is string => typeof entry === 'string');
    } catch {
      return [];
    }
  }
}
