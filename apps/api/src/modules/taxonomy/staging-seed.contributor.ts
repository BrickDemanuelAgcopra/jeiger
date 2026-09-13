/* oxlint-disable no-await-in-loop -- the category loop is sequential because a
   child's `parent_id` is the id the previous iteration written. */
/**
 * A browsable catalogue for staging (`TAX-1`, `TAX-2`, `TAX-3`, `TAX-4`).
 *
 * P41 · TASK-041a · PDD §19 step 1.
 *
 * ## Why this names categories when `db:seed` deliberately refused to
 *
 * `infra/database/scripts/seed.ts` seeds the eleven `TAX-3` attribute *families*
 * and stops there, with the reason written out: "'Amenities' is a requirement,
 * 'Outdoor seating' is copy" — seeding copy as though it were behaviour is how a
 * platform ships somebody's guess as its default taxonomy.
 *
 * That argument is about the **shipped catalogue**, and it still holds: nothing
 * here reaches production, because `db:seed:staging` refuses to run there twice
 * over (`staging-seed.guard.ts`). A staging fixture is disposable data in one
 * environment, and the alternative is not "no invented copy" — it is a staging
 * where no business can be listed, because `businesses.category_id` is not
 * nullable and there is nothing to point it at.
 *
 * The seven names are still chosen to be requirement-anchored rather than
 * imaginative: **Restaurants** is `RST-*`, **Venues** is `EVT-4`'s venue binding
 * and `venue.book`, **Retail** is what `BIZ-5` products hang off. Recorded as an
 * open question so a real launch taxonomy replaces them rather than inherits
 * them.
 *
 * ## The one row here that is not decoration
 *
 * `category_feature_eligibility` for `venue.book` on **Venues**. PDD §6 step 3
 * asks `TAX-4` whether a category is venue-capable, and the registry's rule is
 * that "a hook that cannot answer denies". So without this row the Date Event
 * venue flow denies with reason `mode` in staging — for a correct reason that
 * looks exactly like a bug.
 */

import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { CategoryKind } from '@jeiger/contracts';
import type { DataSource, EntityManager } from 'typeorm';

import { StagingSeedRegistry } from '../../infra/staging-seed/staging-seed.registry.js';
import type { StagingSeedLedger } from '../../infra/staging-seed/staging-seed.ledger.js';
import type {
  StagingSeedContributor,
  StagingSeedOutcome,
} from '../../infra/staging-seed/staging-seed.types.js';
import { CategoryStore } from './categories/category.store.js';
import { AttributeGroupRow } from './entities/attribute-group.entity.js';
import { CategoryFeatureEligibilityRow } from './entities/category-feature-eligibility.entity.js';
import { TopicRow } from './entities/topic.entity.js';

/** Ledger kinds this publishes. */
export const SEED_CATEGORY_KIND = 'category';
export const SEED_TOPIC_KIND = 'topic';

interface SeedCategory {
  readonly slug: string;
  readonly kind: CategoryKind;
  readonly parent: string | null;
  readonly name: string;
  readonly synonyms: readonly string[];
  /** `attribute_groups.key` values, in the order the console shows them. */
  readonly groups: readonly string[];
}

const CATEGORIES: readonly SeedCategory[] = [
  {
    slug: 'restaurants',
    kind: 'business',
    parent: null,
    name: 'Restaurants',
    // `SRCH-1`'s synonym hit is a `categories.synonyms` row, not an analyzer —
    // so staging needs at least one pair that is genuinely a synonym.
    synonyms: ['dining', 'eatery'],
    groups: ['amenities', 'dietary', 'price_level', 'accessibility', 'payment_methods'],
  },
  {
    slug: 'cafes',
    kind: 'business',
    parent: 'restaurants',
    name: 'Cafés',
    synonyms: ['coffee', 'coffee shop'],
    groups: ['amenities', 'wifi', 'price_level'],
  },
  {
    slug: 'bars',
    kind: 'business',
    parent: 'restaurants',
    name: 'Bars',
    synonyms: ['pub', 'tavern'],
    groups: ['amenities', 'ambience', 'price_level'],
  },
  {
    slug: 'venues',
    kind: 'business',
    parent: null,
    name: 'Venues',
    synonyms: ['event space'],
    groups: ['amenities', 'accessibility', 'parking'],
  },
  {
    slug: 'retail',
    kind: 'business',
    parent: null,
    name: 'Retail',
    synonyms: ['shop', 'store'],
    groups: ['payment_methods', 'accessibility', 'parking'],
  },
  {
    slug: 'food-drink',
    kind: 'product',
    parent: null,
    name: 'Food & drink',
    synonyms: [],
    groups: [],
  },
  {
    slug: 'experiences',
    kind: 'product',
    parent: null,
    name: 'Experiences',
    synonyms: [],
    groups: [],
  },
];

/** The `business`-kind categories the fixture listings file under. */
export const SEED_PRIMARY_CATEGORY = 'restaurants';
export const SEED_VENUE_CATEGORY = 'venues';

/**
 * The `product`-kind categories the fixture products file under.
 *
 * Separate from the two above because `CATEGORY_KINDS` keeps the hierarchies
 * apart: a product filed under a business category is a row no product filter
 * can ever match.
 */
export const SEED_FOOD_CATEGORY = 'food-drink';
export const SEED_EXPERIENCE_CATEGORY = 'experiences';

/**
 * Six topics.
 *
 * `TAX-2` gives an event a maximum of five, so six is the smallest set that can
 * exercise the limit being exceeded — a fixture of exactly five would make the
 * refusal untestable in staging.
 */
const TOPICS: readonly { slug: string; name: string }[] = [
  { slug: 'dining', name: 'Dining' },
  { slug: 'nightlife', name: 'Nightlife' },
  { slug: 'outdoors', name: 'Outdoors' },
  { slug: 'live-music', name: 'Live music' },
  { slug: 'wellness', name: 'Wellness' },
  { slug: 'technology', name: 'Technology' },
];

@Injectable()
export class TaxonomyStagingSeedContributor implements OnModuleInit, StagingSeedContributor {
  private readonly logger = new Logger(TaxonomyStagingSeedContributor.name);

  readonly name = 'taxonomy';
  readonly order = 20;

  constructor(
    private readonly registry: StagingSeedRegistry,
    private readonly categories: CategoryStore,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async seed(ledger: StagingSeedLedger): Promise<StagingSeedOutcome> {
    const written = { categories: 0, topics: 0, category_feature_eligibility: 0 };

    await this.dataSource.transaction(async (manager) => {
      const groupIds = await this.attributeGroupIds(manager);

      for (const category of CATEGORIES) {
        const parentId =
          category.parent === null ? null : ledger.get(SEED_CATEGORY_KIND, category.parent);
        const existing = await this.categories.findBySlug(category.kind, parentId, category.slug);
        const row =
          existing ??
          (await this.categories.insert(
            {
              kind: category.kind,
              parentId,
              name: category.name,
              slug: category.slug,
              synonyms: [...category.synonyms],
              status: 'active',
              position: CATEGORIES.indexOf(category),
            },
            manager,
          ));
        if (existing === undefined) written.categories += 1;
        ledger.put(SEED_CATEGORY_KIND, category.slug, row.id);

        // `setGroups` replaces wholesale, so this is idempotent by construction.
        // Silently dropping a key with no group would link fewer families than
        // intended and look like a console someone half-filled, so a missing one
        // is a failure.
        const linked = category.groups.map((key) => {
          const id = groupIds.get(key);
          if (id === undefined) {
            throw new Error(
              `attribute group "${key}" is absent — run \`pnpm --filter api db:seed\` first.`,
            );
          }
          return id;
        });
        await this.categories.setGroups(row.id, linked, manager);
      }

      written.topics = await this.seedTopics(manager);
      written.category_feature_eligibility = await this.seedVenueEligibility(
        manager,
        ledger.get(SEED_CATEGORY_KIND, SEED_VENUE_CATEGORY),
      );

      for (const topic of TOPICS) {
        const row = await manager.getRepository(TopicRow).findOne({ where: { slug: topic.slug } });
        if (row !== null) ledger.put(SEED_TOPIC_KIND, topic.slug, row.id);
      }
    });

    this.logger.log(
      `staging seed: ${String(written.categories)} category / ${String(written.topics)} topic row(s) inserted`,
    );
    return { written };
  }

  private async attributeGroupIds(manager: EntityManager): Promise<Map<string, string>> {
    const rows = await manager.getRepository(AttributeGroupRow).find();
    return new Map(rows.map((row) => [row.key, row.id]));
  }

  private async seedTopics(manager: EntityManager): Promise<number> {
    const repository = manager.getRepository(TopicRow);
    let written = 0;
    for (const topic of TOPICS) {
      if ((await repository.findOne({ where: { slug: topic.slug } })) !== null) continue;
      await repository.insert({ slug: topic.slug, name: topic.name, status: 'active' });
      written += 1;
    }
    return written;
  }

  /**
   * Make the Venues category venue-capable.
   *
   * `enabled: true` explicitly rather than relying on an absent row, because PDD
   * §6 step 3's registry denies when a hook cannot answer — so "no row" and
   * "not eligible" are the same thing, which is the safe default everywhere
   * except in the environment that has to demonstrate the feature.
   */
  private async seedVenueEligibility(manager: EntityManager, categoryId: string): Promise<number> {
    const repository = manager.getRepository(CategoryFeatureEligibilityRow);
    const existing = await repository.findOne({ where: { categoryId, featureKey: 'venue.book' } });
    if (existing !== null) return 0;
    await repository.insert({
      categoryId,
      featureKey: 'venue.book',
      enabled: true,
      note: 'Staging fixture (P41 · TASK-041a): makes the Date Event venue flow reachable.',
      updatedBy: null,
    });
    return 1;
  }
}
