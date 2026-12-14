/**
 * `/businesses` request and response shapes (`BIZ-1`, `BIZ-4`).
 *
 * The arrangement `modules/geo` established and P18 followed: `class-validator`
 * for the shape a route accepts — because the global `ValidationPipe` runs with
 * `whitelist` and `forbidNonWhitelisted`, and an undeclared field is a 400
 * before any code sees it — and **`@IsObject()` plus a zod parse in the
 * service** for the nested structures. Rewriting `VenuePricingSchema` or
 * `WeeklyHoursSchema` as decorated classes would be the same rules stated
 * twice, and `@jeiger/contracts` is the copy `apps/web` and `apps/mobile`
 * validate against.
 *
 * Lengths here are **ceilings against a scripted write**, not the product rule:
 * the rule is `business.description_max_length` and friends, resolved per
 * region by `ConfigStore` inside `BusinessService`. A DTO cannot read config,
 * and a DTO that hard-coded the number would be the thing an administrator's
 * change silently failed to affect.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDefined,
  IsEmail,
  IsISO8601,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  IsUrl,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import type {
  BusinessDigest,
  CertifiedProgramBadge,
  CustomCta,
  PageUpgrades,
} from '@jeiger/contracts';
import {
  BUSINESS_BADGES,
  BUSINESS_STATUSES,
  OPEN_STATES,
  VENUE_AVAILABILITY_STATUSES,
  type BusinessStatus,
} from '@jeiger/contracts';

/* -------------------------------------------------------------- parameters */

export class BusinessParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  businessId!: string;
}

/** `/businesses/:idOrSlug` — a uuid or a slug, resolved by the service. */
export class BusinessRefParamDto {
  @ApiProperty({ example: 'joes-bakery' })
  @IsString()
  @Length(1, 200)
  idOrSlug!: string;
}

export class BusinessAttributeParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  businessId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  attributeId!: string;
}

/* ------------------------------------------------------------------ writes */

/**
 * The listing edit (`BIZ-1`).
 *
 * **`name` is absent, deliberately.** Feature map §7 puts "Approve name
 * changes" in the Super Admin column, so a rename is a `name_change`
 * submission. A `name` field here would be that approval step with no approval
 * in it.
 */
export class UpdateBusinessDto {
  @ApiPropertyOptional({ maxLength: 20_000 })
  @IsOptional()
  @IsString()
  @Length(0, 20_000)
  description?: string | null;

  @ApiPropertyOptional({ type: [String], description: 'Feature map §7 “specialties”.' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @Length(1, 80, { each: true })
  specialties?: string[];

  @ApiPropertyOptional({ maxLength: 20_000 })
  @IsOptional()
  @IsString()
  @Length(0, 20_000)
  history?: string | null;

  @ApiPropertyOptional({ description: 'name, role, bio, photoMediaId — feature map §7.' })
  @IsOptional()
  @IsObject()
  meetTheOwner?: unknown;

  @ApiPropertyOptional({ description: 'line1, line2, locality, region, postalCode, country.' })
  @IsOptional()
  @IsObject()
  address?: unknown;

  @ApiPropertyOptional({ description: '{ latitude, longitude } — the map pin.' })
  @IsOptional()
  @IsObject()
  coordinates?: unknown;

  @ApiPropertyOptional({ format: 'uuid', description: 'A `locations` row (P15).' })
  @IsOptional()
  @IsUUID('4')
  locationId?: string | null;

  @ApiPropertyOptional({ example: '+442071234567' })
  @IsOptional()
  @IsString()
  @Matches(/^\+[1-9]\d{1,14}$/u, { message: 'phone must be an E.164 number' })
  phone?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl({ require_protocol: true })
  @Length(1, 500)
  website?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  @Length(1, 320)
  email?: string | null;

  @ApiPropertyOptional({ enum: [1, 2, 3, 4], description: '`BIZ-1` price range.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(4)
  priceLevel?: 1 | 2 | 3 | 4 | null;

  @ApiPropertyOptional({ minimum: 0, maximum: 500 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(500)
  yearsInBusiness?: number | null;
}

export class SetCategoriesDto {
  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  categoryIds!: string[];

  @ApiProperty({ format: 'uuid', description: 'Must be one of `categoryIds`.' })
  @IsUUID('4')
  primaryCategoryId!: string;
}

export class PutAttributeDto {
  @ApiProperty({
    description:
      'Shaped by the attribute’s `TAX-3` type: a boolean, a number, a string, one option id, ' +
      'or a list of option ids. Validated against the live catalogue.',
  })
  // The service checks the shape against the attribute's type. This decorator
  // only lists `value` for the global pipe: an undecorated property is refused
  // by `forbidNonWhitelisted`, which refused every answer until TASK-291's
  // v0.7.117 walk found it.
  @IsDefined()
  value!: unknown;
}

export class SetHighlightsDto {
  @ApiProperty({
    type: [String],
    description:
      'Keys from `business.highlight_keys`, which ships **empty** — nothing is selectable until ' +
      'an administrator defines the vocabulary (feature map §7 “highlight definitions”).',
  })
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @Length(1, 60, { each: true })
  highlights!: string[];
}

/** TASK-240 (`BIZ-8`): the venue types a listing offers, replaced whole. */
export class SetVenueTypesDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'object' },
    description:
      '`{ venueTypeId, units, details }` per type; validated by `VenueOffersWriteSchema`.',
  })
  @IsArray()
  items!: unknown[];
}

/** TASK-241b (`RST-5`): a venue's spaces and units, replaced whole. */
export class SetVenueLayoutDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'object' },
    description: '`{ id, ref, name, cells }` per space; validated by `VenueLayoutWriteSchema`.',
  })
  @IsArray()
  spaces!: unknown[];

  @ApiProperty({
    type: 'array',
    items: { type: 'object' },
    description: '`{ id, venueTypeId, spaceRef, label, cells }` per unit.',
  })
  @IsArray()
  units!: unknown[];
}

export class SetVenueCapabilityDto {
  @ApiProperty()
  @IsBoolean()
  venueCapable!: boolean;

  @ApiPropertyOptional({ minimum: 1, description: 'Required whenever `venueCapable` is true.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  venueCapacity?: number | null;

  @ApiPropertyOptional({
    description: 'currency, flat, perPerson, minimumSpend, depositPct, notes.',
  })
  @IsOptional()
  @IsObject()
  venuePricing?: unknown;

  @ApiPropertyOptional({ description: 'weekly, blackoutDates, maxAdvanceDays, minNoticeHours.' })
  @IsOptional()
  @IsObject()
  venueAvailability?: unknown;
}

export class SetStatusDto {
  @ApiProperty({ enum: BUSINESS_STATUSES })
  @IsIn(BUSINESS_STATUSES)
  status!: BusinessStatus;

  @ApiPropertyOptional({ description: 'Recorded in `admin_audit` beside the change.' })
  @IsOptional()
  @IsString()
  @Length(1, 2_000)
  note?: string;
}

/* ----------------------------------------------------------------- queries */

export class BusinessListQueryDto {
  @ApiPropertyOptional({ enum: BUSINESS_STATUSES })
  @IsOptional()
  @IsIn(BUSINESS_STATUSES)
  status?: BusinessStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  ownerUserId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  locationId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  categoryId?: string;

  @ApiPropertyOptional({ description: 'Case-insensitive substring on the name.' })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  q?: string;

  /**
   * Venue-capable listings only (`BIZ-4`).
   *
   * `BusinessStore.list` has filtered on this column since P19; the query never
   * exposed it, so feature map §40's *Businesses ├ Venues* had no way to ask
   * for the rows it is about. A boolean rather than a flag so `false` is a
   * question too — "which listings turned it off" is how somebody finds a venue
   * that stopped appearing in event forms.
   */
  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean()
  venueCapable?: boolean;

  /**
   * Claimed listings only, or unclaimed only.
   *
   * §40 names the section *All/Pending/Claimed*, and "claimed" is
   * `claimed_at IS NOT NULL` rather than a status — a published listing nobody
   * has claimed and a published listing with an owner are the same `status` and
   * entirely different things to a support agent.
   */
  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean()
  claimed?: boolean;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/**
 * `GET /businesses/venues` (`BIZ-4`, `EVT-4`).
 *
 * `near` is two query parameters rather than one `lat,lon` string: a comma in a
 * URL is one parse away from a silently wrong pin, and two typed numbers make
 * the failure a 400 with a field name on it.
 */
export class VenueSearchQueryDto {
  @ApiPropertyOptional({ description: 'Free text over the venue’s name.' })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  q?: string;

  @ApiPropertyOptional({ minimum: -90, maximum: 90 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat?: number;

  @ApiPropertyOptional({ minimum: -180, maximum: 180 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  lon?: number;

  @ApiPropertyOptional({ description: 'Defaults to `search.default_radius_km`.' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  @Max(500)
  radiusKm?: number;

  @ApiPropertyOptional({ minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  minCapacity?: number;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  categoryId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'TASK-240: only venues offering this venue type.',
  })
  @IsOptional()
  @IsUUID('all')
  venueTypeId?: string;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({
    format: 'date-time',
    description:
      'P44. The slot the organizer has in mind. With it, each result carries an availability ' +
      'hint; it never filters.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 10080 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_080)
  durationMin?: number;

  @ApiPropertyOptional({ minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  partySize?: number;
}

/* --------------------------------------------------------------- responses */

export class OpenStateResponse {
  @ApiProperty({ enum: OPEN_STATES }) state!: string;
  @ApiPropertyOptional({ format: 'date-time' }) closesAt?: string;
  @ApiPropertyOptional({ format: 'date-time' }) opensAt?: string;
  @ApiPropertyOptional({ description: 'The dated row that decided it, if one did.' })
  label?: string;
}

export class BusinessResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty({ type: [String] }) specialties!: string[];
  @ApiProperty({ nullable: true }) history!: string | null;
  @ApiProperty({ nullable: true }) meetTheOwner!: unknown;
  @ApiProperty({ nullable: true }) address!: unknown;
  @ApiProperty({ nullable: true }) coordinates!: unknown;
  @ApiProperty({ format: 'uuid', nullable: true }) locationId!: string | null;
  @ApiProperty({ nullable: true }) phone!: string | null;
  @ApiProperty({ nullable: true }) website!: string | null;
  @ApiProperty({ nullable: true }) email!: string | null;
  @ApiProperty({ nullable: true }) priceLevel!: number | null;
  @ApiProperty({ nullable: true }) yearsInBusiness!: number | null;
  @ApiProperty({ type: [String], format: 'uuid' }) categoryIds!: string[];
  @ApiProperty({ format: 'uuid', nullable: true }) primaryCategoryId!: string | null;
  @ApiProperty() attributes!: { attributeId: string; value: unknown }[];
  @ApiProperty({ type: [String] }) highlights!: string[];
  @ApiProperty() venueCapable!: boolean;
  @ApiProperty({ nullable: true }) venueCapacity!: number | null;
  @ApiProperty({ nullable: true }) venuePricing!: unknown;
  @ApiProperty({ nullable: true }) venueAvailability!: unknown;
  @ApiProperty({
    description:
      'P44. Venue-capable **and** venue-eligible for its categories right now — what "Create ' +
      'Event here" renders from.',
  })
  venueBookable!: boolean;
  @ApiProperty({ enum: BUSINESS_STATUSES }) status!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) ownerUserId!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true }) claimedAt!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true }) verifiedAt!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true }) licenseVerifiedAt!: string | null;
  /*
   * P82 · `PAGE-1`. The upgrades §25 sells, resolved on the *owner's* plan
   * (`PageUpgradesService`) rather than on the reader's — a stranger looking at
   * a page bought nothing. `logoMediaId`, `cta` and `slideshowMediaIds` are
   * present only while `upgrades.branding` is true, so a lapsed plan hides them
   * without losing what the business wrote.
   */
  @ApiProperty({ description: 'Which §25 upgrades this page carries.' })
  upgrades!: PageUpgrades;
  @ApiProperty({ format: 'uuid', nullable: true }) logoMediaId!: string | null;
  @ApiProperty({ nullable: true }) cta!: CustomCta | null;
  @ApiProperty({ type: [String], format: 'uuid' }) slideshowMediaIds!: string[];
  @ApiProperty({ type: [String], enum: BUSINESS_BADGES }) badges!: string[];
  @ApiProperty({
    type: [Object],
    description:
      'TASK-106o · PRD §12 q1101. The Certified Partner programs this listing holds the ' +
      '`certified` badge in, each `{ programId, badgeLabel }` — the label the badge shows and ' +
      'the id `GET /certified-programs/:id/estimates` reads. Empty exactly when `badges` has ' +
      'no `certified`; answered per request, so a suspension removes it at once.',
  })
  certifiedPrograms!: CertifiedProgramBadge[];
  @ApiProperty({
    nullable: true,
    example: 'GB',
    description:
      'TASK-106o. The country the listing’s rules resolve at (its location’s, as every ' +
      'per-region rule reads it) — the `region` a fair-price estimate is asked for, the same ' +
      'country a referral commission is priced in. `null` for a listing with no location.',
  })
  region!: string | null;
  @ApiProperty({
    nullable: true,
    type: Object,
    description:
      'P84b · feature map §33. The generated summary, the review highlights (each naming the ' +
      'review it was taken from) and the Popular Offerings (each naming one of this listing’s ' +
      'own products). `null` for a listing with no digest **and** for a deployment with ' +
      '`ai.enabled` or the `ai_business_digest` flag off — one shape, because neither is ' +
      'something a reader could act on. Beside `description` and `highlights`, never instead ' +
      'of them: those are the business’s own words.',
  })
  digest!: BusinessDigest | null;
  @ApiProperty({ nullable: true, type: OpenStateResponse }) openState!: OpenStateResponse | null;
  @ApiProperty({ nullable: true, example: 'Europe/London' }) timezone!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class VenueAvailabilityHintResponse {
  @ApiProperty({ enum: VENUE_AVAILABILITY_STATUSES }) status!: string;
  @ApiProperty({ nullable: true }) remainingCapacity!: number | null;
}

export class VenueResultResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true }) coordinates!: unknown;
  @ApiProperty({ nullable: true }) distanceM!: number | null;
  @ApiProperty({ nullable: true }) venueCapacity!: number | null;
  @ApiProperty({ nullable: true }) venuePricing!: unknown;
  @ApiProperty({ nullable: true }) priceLevel!: number | null;
  @ApiProperty({ type: [String], format: 'uuid' }) categoryIds!: string[];
  @ApiProperty({ type: [String], enum: BUSINESS_BADGES }) badges!: string[];
  @ApiProperty({
    nullable: true,
    description: 'P44. Present exactly when the query named a `startsAt`.',
  })
  availability!: VenueAvailabilityHintResponse | null;
}

export class VenueSearchResponse {
  @ApiProperty({ type: [VenueResultResponse] }) items!: VenueResultResponse[];
  @ApiProperty() hasMore!: boolean;
}

export class BusinessPageResponse {
  @ApiProperty({ type: [BusinessResponse] }) items!: BusinessResponse[];
  @ApiProperty() total!: number;
}

/** One row of `GET /me/businesses` — see `MeBusinessesController`. */
export class MyBusinessResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: BUSINESS_STATUSES }) status!: string;
  @ApiProperty({ nullable: true }) locality!: string | null;
  @ApiProperty({ nullable: true }) region!: string | null;
  @ApiProperty({ nullable: true, example: 'GB' }) country!: string | null;
  @ApiProperty() venueCapable!: boolean;
  @ApiProperty({ format: 'date-time', nullable: true }) claimedAt!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true }) verifiedAt!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true }) licenseVerifiedAt!: string | null;
  @ApiProperty({
    type: [String],
    description: 'Business-scoped role keys held **at this listing**.',
  })
  roles!: string[];
  @ApiProperty({
    type: [String],
    description:
      'What those roles confer here. The dashboard draws a control by asking for one of ' +
      'these and never by naming a role.',
  })
  permissions!: string[];
  @ApiProperty({ description: '`businesses.owner_user_id` is this account.' })
  isOwner!: boolean;
}

export class MyBusinessesResponse {
  @ApiProperty({ type: [MyBusinessResponse] }) items!: MyBusinessResponse[];
}
