/**
 * `businesses` — PDD §5.2, `BIZ-1`, `BIZ-2`, `BIZ-4`.
 *
 * PDD §5.2 writes the row as
 * `businesses(id, owner_user_id, name, slug, category_id, location_id, geom,
 * claimed, verified, price_level, hours_json, venue_capable, venue_capacity,
 * venue_pricing_json, status)`. Every column of that is here; four differences
 * are deliberate and each is a decision the abridged schema left open.
 *
 * 1. **`category_id` is not a column.** `catalog.max_categories_per_business`
 *    exists and defaults to three, so a listing files under several categories
 *    and exactly one of them is primary — which is `business_categories` with a
 *    partial unique index, not a single foreign key. A `category_id` beside
 *    that table would be a second answer to the same question.
 *
 * 2. **`claimed` and `verified` are timestamps, not booleans.** `claimed_at`
 *    answers "is it claimed" exactly as well as a boolean does and also answers
 *    "since when", which is the question every support conversation about a
 *    claim opens with. `license_verified_at` is beside `verified_at` because
 *    feature map §7 renders them as two badges: a business can be verified
 *    without holding a licence, and a licence can lapse without the business
 *    becoming unverified.
 *
 * 3. **`hours_json` holds only the weekly hours.** Special dates, holiday
 *    templates and closures are their own tables because each is a *row with a
 *    workflow* — a closure is requested and approved, a special date is edited
 *    on its own — and a JSON blob cannot carry an approval or be indexed by
 *    date.
 *
 * 4. **`venue_availability_json` is here and not in §5.2.** `BIZ-4` asks for
 *    "booking availability" beside capacity and pricing, and the P19 prompt
 *    names the column.
 *
 * `geom` is a `Point` in SRID 4326 and is **never read through the ORM**: the
 * venue radius search needs `ST_DWithin` over a `::geography` cast, which is
 * `BusinessStore`'s explicit SQL. The column is declared for schema parity, the
 * arrangement `locations` and `service_areas` already have.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  CustomCta,
  BusinessAddress,
  BusinessStatus,
  MeetTheOwner,
  PriceLevel,
  VenueAvailability,
  VenuePricing,
  WeeklyHours,
} from '@jeiger/contracts';

@Entity({ name: 'businesses' })
/** The dashboard read: everything one account owns. */
@Index('businesses_owner_idx', ['ownerUserId'])
/** The §40 console read: one queue, oldest first. */
@Index('businesses_status_created_idx', ['status', 'createdAt'])
export class BusinessRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /**
   * The public URL segment. Unique across the platform rather than per region,
   * because a listing's URL must not change when it is re-filed — and because
   * `/businesses/:idOrSlug` has to resolve without knowing where the caller is.
   */
  @Column({ type: 'text', unique: true })
  slug!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  /** Feature map §7's "specialties" — short phrases beside the description. */
  @Column({ type: 'text', array: true, default: () => `'{}'::text[]` })
  specialties!: string[];

  /** §7's "history". */
  @Column({ type: 'text', nullable: true })
  history!: string | null;

  /** §7's "meet-the-owner". A media id inside, never a URL. */
  @Column({ name: 'meet_the_owner_json', type: 'jsonb', nullable: true })
  meetTheOwner!: MeetTheOwner | null;

  @Column({ name: 'address_json', type: 'jsonb', nullable: true })
  address!: BusinessAddress | null;

  /**
   * The map pin. Declared for schema parity and never selected through the ORM
   * — `BusinessStore` decomposes it into two floats on read.
   */
  @Column({
    type: 'geometry',
    spatialFeatureType: 'Point',
    srid: 4326,
    nullable: true,
    select: false,
  })
  geom!: string | null;

  /**
   * The P15 `locations` row this listing sits in.
   *
   * `ON DELETE SET NULL` in the migration, not `CASCADE`: `GEO-1` lets an
   * administrator merge a city away, and that must not delete the businesses
   * that named it.
   */
  @Column({ name: 'location_id', type: 'uuid', nullable: true })
  locationId!: string | null;

  @Column({ name: 'phone_e164', type: 'text', nullable: true })
  phone!: string | null;

  @Column({ type: 'text', nullable: true })
  website!: string | null;

  /**
   * The listing's own contact address.
   *
   * Not encrypted, unlike `users.email_encrypted`: this is a *published*
   * business address that appears on the page, not a person's account
   * identifier. The public projection still drops it unless the listing
   * publishes it, which is a display decision rather than a storage one.
   */
  @Column({ type: 'text', nullable: true })
  email!: string | null;

  @Column({ name: 'price_level', type: 'smallint', nullable: true })
  priceLevel!: PriceLevel | null;

  @Column({ name: 'years_in_business', type: 'int', nullable: true })
  yearsInBusiness!: number | null;

  /** Feature map §7's highlights. Empty until an administrator defines any. */
  @Column({ type: 'text', array: true, default: () => `'{}'::text[]` })
  highlights!: string[];

  /** The weekly schedule. Dated overrides and closures are their own tables. */
  @Column({ name: 'hours_json', type: 'jsonb', default: () => `'{}'::jsonb` })
  hours!: WeeklyHours;

  /** The business's own zone, for `isOpenNow`. Null falls back to its location's. */
  @Column({ type: 'text', nullable: true })
  timezone!: string | null;

  /** The holiday template this listing adopted, if any. */
  @Column({ name: 'holiday_template_id', type: 'uuid', nullable: true })
  holidayTemplateId!: string | null;

  @Column({ name: 'venue_capable', type: 'boolean', default: false })
  venueCapable!: boolean;

  @Column({ name: 'venue_capacity', type: 'int', nullable: true })
  venueCapacity!: number | null;

  @Column({ name: 'venue_pricing_json', type: 'jsonb', nullable: true })
  venuePricing!: VenuePricing | null;

  @Column({ name: 'venue_availability_json', type: 'jsonb', nullable: true })
  venueAvailability!: VenueAvailability | null;

  @Column({ type: 'text', default: 'draft' })
  status!: BusinessStatus;

  /**
   * Who owns the listing. Null for an unclaimed one — and null again after
   * `AUTH-6` erasure, which unclaims rather than deletes: a directory entry is
   * not the erased person's personal data. See `BusinessDataRightsContributor`.
   */
  @Column({ name: 'owner_user_id', type: 'uuid', nullable: true })
  ownerUserId!: string | null;

  @Column({ name: 'claimed_at', type: 'timestamptz', nullable: true })
  claimedAt!: Date | null;

  @Column({ name: 'verified_at', type: 'timestamptz', nullable: true })
  verifiedAt!: Date | null;

  @Column({ name: 'license_verified_at', type: 'timestamptz', nullable: true })
  licenseVerifiedAt!: Date | null;

  /*
   * P82 · `PAGE-1` — §25's Upgrade package. All three are written only with
   * `can('branding')` and rendered only when the listing still holds it, so a
   * lapsed plan hides them without losing what the business wrote.
   */

  /** A `media` item this listing owns. §9 row 2's "logo (upgrade)". */
  @Column({ name: 'logo_media_id', type: 'uuid', nullable: true })
  logoMediaId!: string | null;

  /**
   * The listing's custom call to action: one of `BIZ-5`'s buttons, reworded.
   *
   * Never a URL — a click goes to JEIGER (PRD §12 q503) — so the shape is
   * `{ action, label }` and `resolveCustomCta` hides it when the action is
   * unavailable on this listing.
   */
  @Column({ name: 'cta_json', type: 'jsonb', nullable: true })
  cta!: CustomCta | null;

  /** §25's "photo slideshow", in the listing's order. Ids of its own photos. */
  @Column({ name: 'slideshow_media_ids', type: 'uuid', array: true, default: () => `'{}'::uuid[]` })
  slideshowMediaIds!: string[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
