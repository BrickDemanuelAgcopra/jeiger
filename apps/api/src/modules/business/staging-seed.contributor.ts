/* oxlint-disable no-await-in-loop -- listings and their products are written in
   order inside one transaction; each statement depends on the previous row. */
/**
 * Two published listings with a catalogue, so the platform has something to show
 * (`BIZ-5`, `BIZ-6`, `HOME-1`, `EVT-4`).
 *
 * P41 · TASK-041a · PDD §19 step 1.
 *
 * ## Why a fixture rather than `db:seed:load`
 *
 * `db:seed:load` exists and writes nine hundred products. It is a **load**
 * fixture: its businesses are `Load Fixture 3` in Lisbon, it owns the `f0000…`
 * id space, and `CLEAN=1` deletes exactly what it wrote. A staging environment
 * needs the opposite shape — a handful of listings a person can recognise, sitting
 * in the seeded pilot region, owned by the seeded business accounts, one of them
 * venue-capable — and it must survive somebody running `CLEAN=1` after a load
 * test.
 *
 * Twelve products rather than two: `masonry_featured_ratio` places a featured
 * card every sixth position, so twelve is the smallest catalogue in which that
 * rule does any work at all.
 *
 * ## The forward reference to `media`, and why it is this way round
 *
 * `products.images` holds media ids and `media.owner_id` holds the product id,
 * so one of the two has to know the other's keys before they exist.
 * `staging-seed.ids.ts` derives both, so this contributor writes the products
 * with the media ids already in `images`, publishes those ids to the ledger, and
 * the `content` contributor inserts the rows they name. The alternative — media
 * first — would need product ids it could not have.
 *
 * **Until the `content` contributor runs, these products have `images` pointing
 * at nothing**, and the masonry drops such a card at hydration. That is why the
 * two are adjacent in `order` and why the media contributor declares this one's
 * ledger kind as a `need`: a run that stopped in between would leave a catalogue
 * that looks seeded and shows nothing.
 */

import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';

import { seedId } from '../../infra/staging-seed/staging-seed.ids.js';
import { StagingSeedRegistry } from '../../infra/staging-seed/staging-seed.registry.js';
import type { StagingSeedLedger } from '../../infra/staging-seed/staging-seed.ledger.js';
import type {
  StagingSeedContributor,
  StagingSeedOutcome,
} from '../../infra/staging-seed/staging-seed.types.js';
import { SEED_ACCOUNT_KIND } from '../identity/staging-seed.contributor.js';
import {
  SEED_CATEGORY_KIND,
  SEED_EXPERIENCE_CATEGORY,
  SEED_FOOD_CATEGORY,
  SEED_PRIMARY_CATEGORY,
  SEED_VENUE_CATEGORY,
} from '../taxonomy/staging-seed.contributor.js';
import { SEED_LOCATION_KIND, SEED_PRIMARY_CITY } from '../geo/staging-seed.contributor.js';

/** Ledger kinds this publishes. */
export const SEED_BUSINESS_KIND = 'business';
export const SEED_PRODUCT_KIND = 'product';
/** Media ids the products already point at; the `content` contributor writes the rows. */
export const SEED_PRODUCT_MEDIA_KIND = 'product-media';
/**
 * Who each media row is attributed to, keyed by media id.
 *
 * `media.uploaded_by` is NOT NULL and carries no foreign key to `users` (see
 * `CreateMediaTables`), so the `content` contributor needs a user id and cannot
 * derive one. The listing's owner is the semantically right answer — it is their
 * product photograph — and publishing it per media id means the venue listing's
 * images are not attributed to the restaurant's owner.
 */
export const SEED_MEDIA_UPLOADER_KIND = 'media-uploader';

/** Products per listing. Twelve in total — see the header. */
const PRODUCTS_PER_BUSINESS = 6;

/** One in this many is `featured`, matching the shipped `masonry_featured_ratio`. */
const FEATURED_EVERY = 6;

interface SeedBusiness {
  readonly handle: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  /** The `business`-kind category the listing files under. */
  readonly category: string;
  /**
   * The `product`-kind category its products file under.
   *
   * A separate field because `CATEGORY_KINDS` keeps the two hierarchies apart:
   * "Venues" is a kind of business and "Experiences" is a kind of product, and a
   * product filed under a business category would be a row the product filters
   * can never match.
   */
  readonly productCategory: string;
  readonly venueCapable: boolean;
  readonly venueCapacity: number | null;
  /** The staging account that owns it, by catalogue key. */
  readonly ownerAccount: string;
  readonly productNames: readonly string[];
}

const BUSINESSES: readonly SeedBusiness[] = [
  {
    handle: 'harbour-kitchen',
    slug: 'staging-harbour-kitchen',
    name: 'Harbour Kitchen',
    description:
      'Staging fixture (P41 · TASK-041a). A published restaurant listing with a product catalogue.',
    category: SEED_PRIMARY_CATEGORY,
    productCategory: SEED_FOOD_CATEGORY,
    venueCapable: false,
    venueCapacity: null,
    ownerAccount: 'role-business.owner',
    productNames: [
      'Tasting menu for two',
      'Weekend brunch',
      'Chef’s counter seat',
      'Cellar wine flight',
      'Seasonal dessert board',
      'Coffee and pastry',
    ],
  },
  {
    handle: 'lakeside-loft',
    slug: 'staging-lakeside-loft',
    name: 'Lakeside Loft',
    description:
      'Staging fixture (P41 · TASK-041a). Venue-capable, so the `EVT-4` venue flow has a subject.',
    category: SEED_VENUE_CATEGORY,
    productCategory: SEED_EXPERIENCE_CATEGORY,
    venueCapable: true,
    // A number rather than null because `RSVP-1`'s capacity block and the
    // overlapping-accept refusal both need one to enforce; a venue with no
    // capacity can never demonstrate either.
    venueCapacity: 40,
    ownerAccount: 'role-business.administrator',
    productNames: [
      'Loft hire, evening',
      'Loft hire, full day',
      'Rooftop terrace add-on',
      'Cocktail reception package',
      'Private dining room',
      'Photography session slot',
    ],
  },
];

@Injectable()
export class BusinessStagingSeedContributor implements OnModuleInit, StagingSeedContributor {
  private readonly logger = new Logger(BusinessStagingSeedContributor.name);

  readonly name = 'business';
  readonly order = 70;
  readonly needs = [SEED_ACCOUNT_KIND, SEED_CATEGORY_KIND, SEED_LOCATION_KIND];

  constructor(
    private readonly registry: StagingSeedRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async seed(ledger: StagingSeedLedger): Promise<StagingSeedOutcome> {
    /*
     * The city, when the gazetteer has been imported instead of seeded.
     *
     * `keysOf` rather than `get`: an imported hierarchy publishes only the
     * country (see the geo contributor), and a listing with a country-level
     * `location_id` is still a valid listing — whereas a throw here would make a
     * correctly-imported staging unseedable.
     */
    const locationId = ledger.keysOf(SEED_LOCATION_KIND).includes(SEED_PRIMARY_CITY)
      ? ledger.get(SEED_LOCATION_KIND, SEED_PRIMARY_CITY)
      : ledger.get(SEED_LOCATION_KIND, ledger.keysOf(SEED_LOCATION_KIND)[0] ?? '');

    const written = { businesses: 0, business_categories: 0, products: 0 };

    await this.dataSource.transaction(async (manager) => {
      for (const [businessIndex, business] of BUSINESSES.entries()) {
        const businessId = seedId('business', businessIndex);
        ledger.put(SEED_BUSINESS_KIND, business.handle, businessId);

        written.businesses += await this.upsertBusiness(manager, {
          business,
          businessId,
          locationId,
          ownerUserId: ledger.get(SEED_ACCOUNT_KIND, business.ownerAccount),
        });

        const categoryId = ledger.get(SEED_CATEGORY_KIND, business.category);
        written.business_categories += await this.linkCategory(manager, businessId, categoryId);

        written.products += await this.upsertProducts(manager, {
          ledger,
          business,
          businessIndex,
          businessId,
          ownerUserId: ledger.get(SEED_ACCOUNT_KIND, business.ownerAccount),
          productCategoryId: ledger.get(SEED_CATEGORY_KIND, business.productCategory),
        });
      }
    });

    this.logger.log(
      `staging seed: ${String(written.businesses)} listing(s), ${String(written.products)} product(s)`,
    );
    return { written };
  }

  /** @returns 1 when a row was created, 0 when one already existed. */
  private async upsertBusiness(
    manager: EntityManager,
    input: {
      readonly business: SeedBusiness;
      readonly businessId: string;
      readonly locationId: string;
      readonly ownerUserId: string;
    },
  ): Promise<number> {
    const { business, businessId, locationId, ownerUserId } = input;

    /*
     * `ON CONFLICT (id) DO UPDATE` on the four columns a rerun must repair —
     * `status`, the owner, the location and the venue flags — and on nothing
     * else. Name, description and hours are left alone because staging is where
     * somebody edits a listing to see what the dashboard does with it, and a
     * release that reverted that edit would make the environment useless for the
     * thing it is for.
     */
    const written: { written: boolean }[] = await manager.query(
      `INSERT INTO businesses (id, slug, name, description, status, location_id, owner_user_id,
                               claimed_at, venue_capable, venue_capacity, address_json, hours_json)
            VALUES ($1, $2, $3, $4, 'published', $5, $6, now(), $7, $8, $9::jsonb, '{}'::jsonb)
       ON CONFLICT (id) DO UPDATE
               SET status = 'published',
                   location_id = EXCLUDED.location_id,
                   owner_user_id = EXCLUDED.owner_user_id,
                   venue_capable = EXCLUDED.venue_capable,
                   venue_capacity = EXCLUDED.venue_capacity
         RETURNING (xmax = 0) AS written`,
      [
        businessId,
        business.slug,
        business.name,
        business.description,
        locationId,
        ownerUserId,
        business.venueCapable,
        business.venueCapacity,
        JSON.stringify({ line1: '1 Staging Street', city: 'Toronto', country: 'CA' }),
      ],
    );
    return written.at(0)?.written === true ? 1 : 0;
  }

  private async linkCategory(
    manager: EntityManager,
    businessId: string,
    categoryId: string,
  ): Promise<number> {
    const written: unknown[] = await manager.query(
      `INSERT INTO business_categories (business_id, category_id, is_primary)
            VALUES ($1, $2, true)
       ON CONFLICT (business_id, category_id) DO NOTHING
         RETURNING business_id`,
      [businessId, categoryId],
    );
    return written.length;
  }

  private async upsertProducts(
    manager: EntityManager,
    input: {
      readonly ledger: StagingSeedLedger;
      readonly business: SeedBusiness;
      readonly businessIndex: number;
      readonly businessId: string;
      readonly ownerUserId: string;
      readonly productCategoryId: string;
    },
  ): Promise<number> {
    const { ledger, business, businessIndex, businessId } = input;
    let written = 0;

    for (const [offset, name] of business.productNames.entries()) {
      const index = businessIndex * PRODUCTS_PER_BUSINESS + offset;
      const productId = seedId('product', index);
      const mediaId = seedId('media', index);

      ledger.put(SEED_PRODUCT_KIND, `${business.handle}-${String(offset)}`, productId);
      // Keyed by product id, because that is what `media.owner_id` must be and
      // the media contributor should not have to re-derive an index.
      ledger.put(SEED_PRODUCT_MEDIA_KIND, productId, mediaId);
      ledger.put(SEED_MEDIA_UPLOADER_KIND, mediaId, input.ownerUserId);

      const rows: { written: boolean }[] = await manager.query(
        `INSERT INTO products (id, business_id, slug, name, description, price_minor, currency,
                               category_id, images, status, featured, stock_status)
              VALUES ($1, $2, $3, $4, $5, $6, 'CAD', $7, ARRAY[$8]::uuid[], 'active', $9, 'in_stock')
         ON CONFLICT (id) DO UPDATE
                 SET status = 'active',
                     images = EXCLUDED.images,
                     featured = EXCLUDED.featured
           RETURNING (xmax = 0) AS written`,
        [
          productId,
          businessId,
          `${business.handle}-${String(offset)}`,
          name,
          `Staging fixture product for ${business.name}.`,
          // Integer minor units, spread so nothing downstream can be right by
          // accident on a single value (CLAUDE.md: never float money).
          1_500 + index * 750,
          input.productCategoryId,
          mediaId,
          index % FEATURED_EVERY === 0,
        ],
      );
      if (rows.at(0)?.written === true) written += 1;
    }

    return written;
  }
}
