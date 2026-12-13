/**
 * The public product surface — `BIZ-3`'s read, the Theme search, and
 * `HOME-3`'s card actions.
 *
 * **The reads are `@Public()`; the actions are not.** A product card is a
 * directory entry that search engines, logged-out visitors and the masonry feed
 * all read. Recording that *somebody* liked something requires knowing who, and
 * the daily like ceiling is per account — an anonymous action would be a
 * counter anyone could move without limit.
 *
 * **A product that is not live is a 404, never a 403**, and so is one whose
 * listing has not cleared the §8 queue. A 403 would confirm that a product
 * exists at that id and let somebody enumerate what a business is preparing.
 *
 * ## Why there is no `@Requires()` on the actions route
 *
 * Liking, sharing or wishlisting a product is not a capability anybody sells,
 * and a `@Requires` with no entitlement behind it reads as enforcement while
 * enforcing nothing — the argument `BusinessSubmissionsController` records.
 * What does apply is the throttler's default bucket (300/minute, sized so a
 * masonry scroll never trips it) and `product.likes_per_user_per_day`.
 *
 * `create_event` is the one action that *will* gain a gate, and it will gain it
 * where the event is actually created: `POST /events/drafts` is P23's, behind
 * `@Requires('event.create.meetup' | 'event.create.date')`. Recording that
 * somebody tapped the menu item is not creating an event, and gating the tap
 * would hide the upsell that the deny response exists to show.
 *
 * **P22 gave `wishlist` and `rate` effects**, through a port `modules/content`
 * exports — so this route can now answer 403 for a full collection or 400 for a
 * rating outside the configured scale. Neither is an entitlement denial, and
 * neither needs a `@Requires`: `collection.max_items` and
 * `review.rating_scale_max` are config rows, not plan capabilities.
 *
 * ## Like, Wishlist and Rate as state (TASK-181 · q1292)
 *
 * `PUT|DELETE :productId/like`, `PUT|DELETE :productId/wishlist` and
 * `PUT :productId/rating` set the viewer's own state and answer it, each
 * idempotent; `GET viewer-state` reads it back for a feed page in one call.
 * The same posture as the actions route — signed in, no `@Requires`, the
 * default throttler bucket and the daily like ceiling. `GET :productId` stays
 * public and adds the people counts, and the viewer's state when the request
 * carries a session (`@Req()`, never `@CurrentUser()` on a public route).
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  NotFoundException,
  Optional,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { ProductActionSchema } from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  ProductActionDto,
  ProductActionResponse,
  ProductLikeResponse,
  ProductParamDto,
  ProductRatingDto,
  ProductRatingResponse,
  ProductSearchQueryDto,
  ProductSearchResponse,
  ProductStatsResponse,
  ProductViewerStatePageResponse,
  ProductViewerStateQueryDto,
  ProductViewResponse,
  ProductWishlistResponse,
  ProductWishQueryDto,
} from './dto/product.dto.js';
import { ProductActionRejectedError, ProductActionService } from './product-action.service.js';
import { VenueKindService } from '../venue/venue-kind.service.js';
import { ProductSearchService } from './product-search.service.js';
import { ProductTypeService } from './product-type.service.js';
import { ProductVariantService } from './product-variant.service.js';
import { ProductRejectedError, ProductService } from './product.service.js';
import { toProductResponse } from './product.presenter.js';
import { ProductPermitService } from './product-permit.service.js';

/**
 * The slice of the request this reads — the shape `EntitlementRequest` uses.
 *
 * The country comes from `request.geo`, which `GeoContextMiddleware` writes
 * from edge headers, and **never** from a parameter. `HOME-6` asks for
 * visualizations by region, and a caller who could name their own would be
 * writing that dimension of the analytics themselves.
 */
interface GeoAwareRequest {
  geo?: { country?: string };
}

@ApiTags('products')
@Controller({ path: 'products', version: '1' })
export class ProductsController {
  constructor(
    private readonly products: ProductService,
    private readonly search: ProductSearchService,
    private readonly actions: ProductActionService,
    /** TASK-251b · the listing's venue kind on the product page; absent in a hand-built test. */
    @Optional() private readonly venueKinds?: VenueKindService,
    /** TASK-292 · the Specifications block's data; absent in a hand-built test. */
    @Optional() private readonly types?: ProductTypeService,
    /** TASK-294 · the variant pickers' data, and "from ₱X" on a grid; absent in a hand-built test. */
    @Optional() private readonly variants?: ProductVariantService,
    /** TASK-295 · the Permits line (kind and number, never a proof); absent in a hand-built test. */
    @Optional() private readonly permits?: ProductPermitService,
  ) {}

  /**
   * `GET /products/search` — `BIZ-3`'s Theme search.
   *
   * **Declared before `:productId`**, because `path-to-regexp` matches in
   * declaration order and `search` would otherwise be read as an id. Postgres
   * today; P21 moves it to `product_index` and `ProductSearchQuery` is fixed in
   * `@jeiger/contracts` so the move does not change this caller.
   */
  @Get('search')
  @Public()
  @ApiOperation({
    summary: 'Live products of published businesses, by name, description or tag.',
    description:
      'A draft, pending, rejected or archived product is absent, and so is every product of a ' +
      'listing that has not cleared the §8 submission queue — not merely unranked.',
  })
  @ApiOkResponse({ type: ProductSearchResponse })
  async searchProducts(@Query() query: ProductSearchQueryDto): Promise<ProductSearchResponse> {
    const page = await this.search.search({
      ...(query.q === undefined ? {} : { q: query.q }),
      ...(query.businessId === undefined ? {} : { businessId: query.businessId }),
      ...(query.categoryId === undefined ? {} : { categoryId: query.categoryId }),
      ...(query.tags === undefined ? {} : { tags: query.tags }),
      ...(query.featuredOnly === undefined ? {} : { featuredOnly: query.featuredOnly }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.offset === undefined ? {} : { offset: query.offset }),
    });
    // TASK-293: the catalogue grid shows "₱24.19 / 100 g" beside the price.
    // TASK-294: and "from ₱X" for a product sold in variants.
    const ids = page.items.map((item) => item.id);
    // TASK-296: and a service's terms ("from ₱X", a range).
    const [pricing, withVariants, terms] = await Promise.all([
      this.types?.unitPricingFor(ids) ?? Promise.resolve(null),
      this.variants?.withVariants(ids) ?? Promise.resolve(null),
      this.types?.serviceTermsFor(ids) ?? Promise.resolve(null),
    ]);
    for (const item of page.items) {
      const unitPricing = pricing?.get(item.id);
      if (unitPricing !== undefined) Object.assign(item, { unitPricing });
      const serviceTerms = terms?.get(item.id);
      if (serviceTerms !== undefined) Object.assign(item, { serviceTerms });
      if (withVariants?.has(item.id) === true) Object.assign(item, { hasVariants: true });
    }
    return page;
  }

  /**
   * `GET /products/viewer-state?ids=…` — the viewer's like, Wishlist and rating
   * for a feed page (q1292). Declared before `:productId` for the reason
   * `search` is. Signed in: a visitor has no state to ask about.
   */
  @Get('viewer-state')
  @ApiBearerAuth()
  @ApiOperation({
    summary: "The viewer's like, Wishlist and rating for a page of products.",
    description: 'One row per id, in the order asked; `myRating` is null until rated.',
  })
  @ApiOkResponse({ type: ProductViewerStatePageResponse })
  async viewerState(
    @CurrentUser() principal: Principal,
    @Query() query: ProductViewerStateQueryDto,
  ): Promise<ProductViewerStatePageResponse> {
    return this.actions.viewerState(principal, query.ids);
  }

  @Get(':productId')
  @Public()
  @ApiOperation({
    summary: 'One live product, on a published listing.',
    description:
      'With the people who like it and have it in a Wishlist, and — signed in — the ' +
      "viewer's own like, Wishlist and rating.",
  })
  @ApiOkResponse({ type: ProductViewResponse })
  @ApiNotFoundResponse({ description: 'No such product, or it is not live.' })
  async get(
    @Req() request: RequestWithPrincipal,
    @Param() params: ProductParamDto,
  ): Promise<ProductViewResponse> {
    return translate(async () => {
      const product = toProductResponse(await this.products.getPublic(params.productId));
      const [view, venueKind, specs, variants, permits] = await Promise.all([
        this.actions.viewFor(product.id, request.user ?? null),
        this.venueKinds?.kindOf(product.businessId) ?? Promise.resolve(null),
        this.types?.specsFor(product.id) ?? Promise.resolve({ serviceTerms: null }),
        this.variants?.variantsFor(product.id) ?? Promise.resolve({}),
        this.permits?.publicPermitsFor(product.id) ?? Promise.resolve([]),
      ]);
      // TASK-296 (PDD §8.15 E): a service's Book, by the listing's own Book rule.
      const booking =
        specs.serviceTerms == null ? null : await this.products.bookingFor(product.businessId);
      // TASK-251b (q1479): a venue's page offers Host a Party / Get a Friendly Game Going.
      // TASK-295: the approved, unexpired permits as kind, number and issuer — never a proof.
      return {
        ...product,
        ...specs,
        ...variants,
        ...view,
        ...(venueKind === null ? {} : { venueKind }),
        ...(permits.length === 0 ? {} : { permits }),
        ...(booking === null ? {} : { booking }),
      };
    });
  }

  /**
   * `GET /products/:productId/stats` — `HOME-6`'s numbers for one card.
   *
   * Public, because they are the engagement figures the card itself renders.
   * They are counts of actions, not a rating average: the average a card shows
   * is a P22 review aggregate, which owns the "hidden below threshold" rule.
   */
  @Get(':productId/stats')
  @Public()
  @ApiOperation({
    summary: 'Taps: likes, wishlists, ratings, gifts, events, shares and visits.',
    description:
      'How many times each was pressed (`HOME-6`). The people who like a product or hold it in ' +
      'a Wishlist now are `likeCount` and `wishlistCount` on the product itself.',
  })
  @ApiOkResponse({ type: ProductStatsResponse })
  async stats(@Param() params: ProductParamDto): Promise<ProductStatsResponse> {
    return translate(async () => {
      await this.products.getPublic(params.productId);
      return this.products.statsFor(params.productId);
    });
  }

  /**
   * `POST /products/:productId/actions` — PDD §7 step 4.
   *
   * Records the action in Cassandra, schedules the debounced roll-up, and — for
   * `wishlist` and `rate` — performs the effect through `modules/content`: a
   * collection entry and a review. `create_event` is still P23's draft and
   * `gift` is still P76's payment; `gift` is refused by name rather than
   * logged, because a counter for a gift nobody can pay for is a number that
   * means nothing.
   *
   * A `visit` answers with the moderated URL rather than redirecting to it, so
   * the client chooses how to open it and this endpoint never becomes an open
   * redirector.
   */
  @Post(':productId/actions')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Record a masonry card action.',
    description:
      'like · wishlist · rate · share · visit · create_event. `gift` arrives with the payment ' +
      'flow. Likes are capped per account per day by `product.likes_per_user_per_day`.',
  })
  @ApiOkResponse({ type: ProductActionResponse })
  @ApiTooManyRequestsResponse({ description: 'The daily like limit is spent.' })
  async act(
    @CurrentUser() principal: Principal,
    @Req() request: GeoAwareRequest,
    @Param() params: ProductParamDto,
    @Body() body: ProductActionDto,
  ): Promise<ProductActionResponse> {
    // The DTO validated the fields; this validates the *pairing* of `rate` with
    // its number, which is a refinement `class-validator` cannot state cleanly
    // and which every client already applies from the shared schema.
    const parsed = ProductActionSchema.safeParse({
      type: body.type,
      ...(body.rating === undefined ? {} : { rating: body.rating }),
    });
    if (!parsed.success) {
      throw new BadRequestException(
        'A rate action carries a rating, and no other action carries one.',
      );
    }

    return translate(async () =>
      this.actions.record(params.productId, parsed.data, principal, request.geo?.country ?? null),
    );
  }

  /** `PUT /products/:productId/like` — like it; a second press is a no-op (q1292). */
  @Put(':productId/like')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Like a product. Idempotent.',
    description: 'Only a new like spends `product.likes_per_user_per_day` and writes a log row.',
  })
  @ApiOkResponse({ type: ProductLikeResponse })
  @ApiTooManyRequestsResponse({ description: 'The daily like limit is spent.' })
  async like(
    @CurrentUser() principal: Principal,
    @Req() request: GeoAwareRequest,
    @Param() params: ProductParamDto,
  ): Promise<ProductLikeResponse> {
    return translate(async () =>
      this.actions.setLike(params.productId, principal, request.geo?.country ?? null, true),
    );
  }

  /** `DELETE /products/:productId/like` — take the like back. Idempotent. */
  @Delete(':productId/like')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Un-like a product. Idempotent.' })
  @ApiOkResponse({ type: ProductLikeResponse })
  async unlike(
    @CurrentUser() principal: Principal,
    @Req() request: GeoAwareRequest,
    @Param() params: ProductParamDto,
  ): Promise<ProductLikeResponse> {
    return translate(async () =>
      this.actions.setLike(params.productId, principal, request.geo?.country ?? null, false),
    );
  }

  /** `PUT /products/:productId/wishlist` — into the default Wishlist. Idempotent. */
  @Put(':productId/wishlist')
  @ApiBearerAuth()
  @ApiOperation({ summary: "Add a product to the viewer's Wishlist. Idempotent." })
  @ApiOkResponse({ type: ProductWishlistResponse })
  @ApiUnprocessableEntityResponse({
    description: 'TASK-294: `variant_unavailable` — `variantId` is not an active option of it.',
  })
  async wish(
    @CurrentUser() principal: Principal,
    @Req() request: GeoAwareRequest,
    @Param() params: ProductParamDto,
    @Query() query: ProductWishQueryDto,
  ): Promise<ProductWishlistResponse> {
    return translate(async () =>
      this.actions.setWishlist(
        params.productId,
        principal,
        request.geo?.country ?? null,
        true,
        query.variantId,
      ),
    );
  }

  /** `DELETE /products/:productId/wishlist` — out of the default Wishlist. Idempotent. */
  @Delete(':productId/wishlist')
  @ApiBearerAuth()
  @ApiOperation({ summary: "Take a product out of the viewer's Wishlist. Idempotent." })
  @ApiOkResponse({ type: ProductWishlistResponse })
  async unwish(
    @CurrentUser() principal: Principal,
    @Req() request: GeoAwareRequest,
    @Param() params: ProductParamDto,
  ): Promise<ProductWishlistResponse> {
    return translate(async () =>
      this.actions.setWishlist(params.productId, principal, request.geo?.country ?? null, false),
    );
  }

  /** `PUT /products/:productId/rating` — the caller's one rating, upserted. */
  @Put(':productId/rating')
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Set the viewer's rating of a product.",
    description: 'An upsert of their review; the scale is `review.rating_scale_max`.',
  })
  @ApiOkResponse({ type: ProductRatingResponse })
  async rate(
    @CurrentUser() principal: Principal,
    @Req() request: GeoAwareRequest,
    @Param() params: ProductParamDto,
    @Body() body: ProductRatingDto,
  ): Promise<ProductRatingResponse> {
    return translate(async () =>
      this.actions.rate(params.productId, principal, request.geo?.country ?? null, body.rating),
    );
  }
}

/**
 * Domain refusals to HTTP.
 *
 * In one place rather than a `try` per handler, and mapped by *reason* rather
 * than by message — the `business-listing.controller.ts` arrangement. An
 * unrecognised error is rethrown untouched so the filter reports a 500 rather
 * than this function guessing.
 */
export async function translate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ProductRejectedError) {
      if (error.reason === 'not_found') throw new NotFoundException(error.message);
      // The featured ceiling is a *plan* refusal, so it answers like every
      // other entitlement denial does: a 403 the client can render an upgrade
      // prompt from, rather than a 400 that reads as a malformed request.
      if (error.reason === 'too_many_featured') {
        throw new ForbiddenException({ message: error.message, reason: 'plan' });
      }
      throw new BadRequestException(error.message);
    }
    if (error instanceof ProductActionRejectedError) {
      if (error.reason === 'not_found') throw new NotFoundException(error.message);
      if (error.reason === 'rate_limited') {
        /*
         * `HttpException` rather than `ThrottlerException`: the latter belongs
         * to `@nestjs/throttler` and this is a different limit entirely — the
         * argument `auth-error.mapper.ts` records. The filter maps the status
         * to the `rate_limited` reason for the body.
         */
        throw new HttpException(
          { message: error.message, reason: 'rate_limited' },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      throw new BadRequestException(error.message);
    }
    throw error;
  }
}
