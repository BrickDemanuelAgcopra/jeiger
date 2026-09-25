/**
 * The seam `modules/cms` fills — feature map §6's "CMS hero & sections".
 *
 * Feature map §6 puts "CMS hero & sections" in the Super Admin column beside
 * the masonry rules, and §36 gives the CMS "Homepage hero, headings, sections,
 * featured categories/businesses/products/events/groups/cities, Hot & New,
 * collections, city guides, editorial stories, banners, testimonials". All of
 * that is **P90**, and `modules/cms` is the provider it registers
 * (`CmsFeedSectionsProvider`).
 *
 * So this is a registry, not an implementation: the `ModeEligibilityRegistry` /
 * `GeoEligibilityRegistry` / `DataRightsRegistry` shape, which is how every
 * cross-module contribution in this codebase is made. P90 calls
 * {@link FeedSectionRegistry.register} in its own `onModuleInit` and the home
 * feed starts carrying editorial bands, with no change here and none in
 * `apps/web`.
 *
 * ## Why the seam exists now rather than at P90
 *
 * Because `apps/web`'s home page is P29, sixty prompts earlier. A feed response
 * with no `sections` field would mean either a second request the client makes
 * only once the CMS exists — a round trip that is pure latency until then — or
 * P29's home page being rebuilt when it arrives. An always-present array that
 * is empty costs two bytes and settles the wire contract now.
 *
 * ## Failures are empty, never fatal
 *
 * A provider that throws contributes nothing and is logged. A home page that
 * 500s because a marketing banner could not be fetched would be a worse
 * outcome than a home page with no banner — and the grid, which is the product,
 * does not depend on it. The same posture `FlagsService` takes: every failure
 * resolves to the safe answer.
 *
 * ## What a provider is told
 *
 * The region and the viewer's language, and nothing else. Not the account:
 * editorial bands are a *place and language* decision (feature map §36 lists
 * "city guides" and "localization"), and a provider that could see the viewer
 * would be a recommendation engine, which is `recommendation.weights` and P83.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { FeedSection } from '@jeiger/contracts';

/** What a section provider is told about the request. */
export interface FeedSectionContext {
  /** ISO-3166 alpha-2, or `global` when the request resolved no country. */
  readonly region: string;
  /** The resolved location, when the request had one. */
  readonly locationId: string | null;
  /**
   * P90: the language the reader asked for (`?locale=`), when it asked. A
   * provider falls back to the region's default language itself.
   */
  readonly locale?: string | undefined;
}

export interface FeedSectionProvider {
  /** For the boot log, and so a second registration replaces rather than duplicates. */
  readonly name: string;
  sectionsFor(context: FeedSectionContext): Promise<FeedSection[]>;
}

@Injectable()
export class FeedSectionRegistry {
  private readonly logger = new Logger(FeedSectionRegistry.name);
  private readonly providers = new Map<string, FeedSectionProvider>();

  /** Register one provider. Called from the contributor's own `onModuleInit`. */
  register(provider: FeedSectionProvider): void {
    if (this.providers.has(provider.name)) {
      this.logger.warn(`feed section provider "${provider.name}" was registered again`);
    }
    this.providers.set(provider.name, provider);
  }

  /** The registered names, for the boot log. */
  registered(): string[] {
    return [...this.providers.keys()];
  }

  /**
   * Every provider's bands, in `afterPosition` order.
   *
   * Sorted here rather than trusted from the providers, because with two of
   * them registered neither can know where the other's bands land — and a
   * client rendering "after card 6" has to receive them in the order it will
   * insert them.
   */
  async sectionsFor(context: FeedSectionContext): Promise<FeedSection[]> {
    if (this.providers.size === 0) return [];

    const results = await Promise.all(
      [...this.providers.values()].map(async (provider) => {
        try {
          return await provider.sectionsFor(context);
        } catch (error) {
          this.logger.error(
            `feed section provider "${provider.name}" failed: ` +
              (error instanceof Error ? error.message : 'unknown error'),
          );
          return [];
        }
      }),
    );

    return results
      .flat()
      .toSorted(
        (left, right) =>
          left.afterPosition - right.afterPosition || (left.key < right.key ? -1 : 1),
      );
  }
}
