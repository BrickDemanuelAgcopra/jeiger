/**
 * Feature map §33's "AI gift suggestions" (P84a · `AI-1`, `HOME-5`; ADR-096).
 *
 * ## The candidate list is the privacy boundary
 *
 * The model is shown products the platform already offers the **sender**, and
 * whatever is **publicly readable** about the recipient: the product ids on
 * their shareable Wishlists (`WISHLIST_GIFTS.publicWishlistProducts`, which
 * applies collections' own visibility rule) and the interest keys
 * `PROFILE_ATTRIBUTES` calls public. Never a private list, never a hidden
 * attribute, never a name, an address or a birthdate — and ADR-034 §9 already
 * keeps the prompt itself out of every log.
 *
 * That is also why the wishlist read is a **method on content's port** rather
 * than a query here: whether this sender may see that list is a collections
 * rule, and a second copy of it in `modules/commerce` is a second place for it
 * to go wrong.
 *
 * ## A model that finds nothing says so
 *
 * With nothing public to ground on there is no suggestion — not a fallback
 * drawn from what the *sender* likes, which would be a recommendation wearing
 * a suggestion's clothes and would read to the sender as something the
 * platform knows about the recipient.
 *
 * ## Why this answers rather than throws
 *
 * `@Requires('gift.send')` is a **boolean** in §29's matrix, so the guard
 * consumes nothing and a refusal costs the sender nothing. That is what lets
 * this take `QaAiAnswer`'s shape — one `available: false` for AI off, no
 * prompt, no flag, a refusal, a timeout, prose, or every candidate invented.
 * The two event features are gated by a **quota** and therefore throw instead;
 * `event-ai.ts` has the argument.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  GIFT_SUGGESTIONS_UNAVAILABLE,
  GIFT_SUGGESTION_MAX,
  parseGiftSuggestions,
  productTag,
  type AiCandidate,
  type GiftCandidateProduct,
  type GiftSuggestions,
} from '@jeiger/contracts';

import { AI_ENGINE, type AiCallContext, type AiEnginePort } from '../../ai/ai.port.js';
import { PRODUCT_FEED, type ProductFeedPort } from '../../business/products/product-feed.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  WISHLIST_GIFTS,
  type WishlistGiftsPort,
} from '../../content/collections/wishlist-gifts.port.js';
import { FlagsService } from '../../flags/flags.service.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  PROFILE_ATTRIBUTES,
  type ProfileAttributeLookup,
} from '../../profile/directory/profile-attributes.port.js';

/**
 * What the sender is asking about.
 *
 * One recipient, by account. A wishlist **link** is already a gift target
 * (`POST /gifts` takes `collectionId` + `itemId`) and somebody holding the link
 * is looking at the list, so re-reading it back to them through a model would
 * be a call nobody needed.
 */
export interface GiftSuggestionRequest {
  readonly principal: Principal;
  readonly recipientUserId: string;
  readonly region: string | null;
}

/** How many wishlist products are worth reading before the list is the answer. */
const WISHLIST_READ_MAX = 20;

@Injectable()
export class GiftSuggestionsService {
  private readonly logger = new Logger(GiftSuggestionsService.name);

  constructor(
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    /*
     * Optional for `QaRagService`'s reason: `CommerceModule` is imported by
     * composition roots that have no `AiModule`. An absent engine is "no
     * suggestions", not a process that will not start.
     */
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
    @Optional() @Inject(PRODUCT_FEED) private readonly products: ProductFeedPort | null = null,
    @Optional() @Inject(WISHLIST_GIFTS) private readonly wishlists: WishlistGiftsPort | null = null,
    @Optional()
    @Inject(PROFILE_ATTRIBUTES)
    private readonly profiles: ProfileAttributeLookup | null = null,
  ) {}

  async suggest(request: GiftSuggestionRequest): Promise<GiftSuggestions> {
    const scope = request.region === null ? {} : { region: request.region };

    const on = await this.flags.isOn('ai_gift_suggestions', {
      userId: request.principal.id,
      ...(request.region === null ? {} : { country: request.region }),
    });
    if (!on) return GIFT_SUGGESTIONS_UNAVAILABLE;
    if (this.ai === null || !(await this.ai.isEnabled())) return GIFT_SUGGESTIONS_UNAVAILABLE;

    const [promptKey, timeoutMs, size] = await Promise.all([
      this.config.get('gift.suggest_prompt_key', scope),
      this.config.get('gift.suggest_timeout_ms', scope),
      this.config.get('gift.suggest_candidates', scope),
    ]);

    const about = await this.groundingFor(request);
    // Nothing public about this person is nothing to suggest from. See the
    // header: the fallback would be about the sender, not the recipient.
    if (about === null) return GIFT_SUGGESTIONS_UNAVAILABLE;

    const candidates = await this.candidates(size);
    if (candidates.length === 0) return GIFT_SUGGESTIONS_UNAVAILABLE;

    const context: AiCallContext = {
      userId: request.principal.id,
      audience: 'consumer',
      ...(request.region === null ? {} : { country: request.region }),
    };

    const completion = await this.run(
      promptKey,
      {
        interests: about.interests.join(', '),
        wishlist: about.wishlist.join('\n'),
        products: candidates
          .map((candidate) => `${candidate.tag}: ${candidate.value.productName}`)
          .join('\n'),
        max: String(GIFT_SUGGESTION_MAX),
      },
      context,
      timeoutMs,
    );
    if (completion === null) return GIFT_SUGGESTIONS_UNAVAILABLE;

    const items = parseGiftSuggestions(completion, candidates);
    if (items === null) {
      // Never the completion — ADR-034 §9.
      this.logger.debug(`The gift suggester answered "${promptKey}" unusably`);
      return GIFT_SUGGESTIONS_UNAVAILABLE;
    }
    return { available: true, items };
  }

  /* ---------------------------------------------------------- grounding */

  /**
   * What may be said about the recipient, or `null` for "nothing public".
   *
   * Both halves fail soft to empty: an unreachable profile module should cost
   * the interests, not the suggestion. What is *not* soft is the end state —
   * with neither an interest nor a wishlist entry, there is no answer.
   */
  private async groundingFor(
    request: GiftSuggestionRequest,
  ): Promise<{ interests: readonly string[]; wishlist: readonly string[] } | null> {
    const [interests, wishlistIds] = await Promise.all([
      this.interestsOf(request.recipientUserId),
      this.wishlistOf(request.principal, request.recipientUserId),
    ]);

    const wishlist = await this.namesOf(wishlistIds);
    if (interests.length === 0 && wishlist.length === 0) return null;
    return { interests, wishlist };
  }

  private async interestsOf(userId: string): Promise<readonly string[]> {
    if (this.profiles === null) return [];
    try {
      const attributes = await this.profiles.publicAttributesOf([userId]);
      return attributes.get(userId)?.interests ?? [];
    } catch (error) {
      this.logger.warn(`Could not read public interests: ${messageOf(error)}`);
      return [];
    }
  }

  private async wishlistOf(principal: Principal, ownerId: string): Promise<readonly string[]> {
    if (this.wishlists === null) return [];
    try {
      return await this.wishlists.publicWishlistProducts(principal, ownerId, WISHLIST_READ_MAX);
    } catch (error) {
      this.logger.warn(`Could not read a public wishlist: ${messageOf(error)}`);
      return [];
    }
  }

  /** Wishlist ids become names, because a model cannot read a uuid. */
  private async namesOf(productIds: readonly string[]): Promise<string[]> {
    if (this.products === null || productIds.length === 0) return [];
    try {
      const cards = await this.products.cards(productIds);
      return productIds
        .map((id) => cards.get(id)?.name)
        .filter((name): name is string => name !== undefined);
    } catch (error) {
      this.logger.warn(`Could not read wishlist product names: ${messageOf(error)}`);
      return [];
    }
  }

  /**
   * What the sender could actually gift, as `P1`…
   *
   * `PRODUCT_FEED.candidates` with no anchor: the masonry's own eligibility
   * rules — a live product on a published listing — without a geography. A
   * gift is posted or redeemed at a business, so "near the sender" is the
   * wrong filter, and applying one would quietly make the feature worse in
   * every market with a thin local catalogue.
   */
  private async candidates(limit: number): Promise<AiCandidate<GiftCandidateProduct>[]> {
    if (limit === 0 || this.products === null) return [];
    try {
      const rows = await this.products.candidates({ anchor: null, limit });
      const cards = await this.products.cards(rows.map((row) => row.productId));
      const values: GiftCandidateProduct[] = [];
      for (const row of rows) {
        const card = cards.get(row.productId);
        if (card === undefined) continue;
        values.push({
          productId: card.productId,
          productName: card.name,
          businessId: card.businessId,
          businessName: card.businessName,
        });
      }
      return values.map((value, index) => ({ tag: productTag(index), value }));
    } catch (error) {
      this.logger.warn(`Could not read gift candidates: ${messageOf(error)}`);
      return [];
    }
  }

  /* -------------------------------------------------------------- model */

  /** The `AiEventDrafter` idiom; see its header for why the bound is twice. */
  private async run(
    promptKey: string,
    variables: Readonly<Record<string, string>>,
    context: AiCallContext,
    timeoutMs: number,
  ): Promise<string | null> {
    if (this.ai === null) return null;
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });

    // No `consume: false` here, unlike the event features: `gift.send` is a
    // boolean, so the route's guard spent nothing and the prompt row's own
    // feature key is the only gate that could.
    const run = this.ai.run(promptKey, variables, context, { timeoutMs });
    run.catch(() => undefined);

    try {
      return await Promise.race([run.then((answer) => answer.text).catch(() => null), bound]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
