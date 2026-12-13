/**
 * `/products/:id` — the product page (`HOME-8`, TASK-132; feature map §6
 * "Product page"; PRD §12 q719, q839 decided).
 *
 * What a masonry card (anywhere on it) and a product search result open: the
 * photographs, the price, the description, the business it belongs to, every
 * card action as a button, the product's rating summary and reviews (`REV-1`),
 * and its comments (`HOME-9`). Until TASK-132 this route only redirected to the
 * listing's products tab, because no document named a product page; the owner
 * decided one on 2026-10-21.
 *
 * ## Public, like the listing it belongs to
 *
 * `/products/:id` is public by exact id shape in `lib/routes.ts` (P94a). A
 * signed-out visitor sees everything; the writes are drawn marked "Sign in" and
 * lead to `/login?next=` this page.
 *
 * ## A sponsored unit's id is kept
 *
 * A sponsored link lands here with `?jeiger_unit=` (q987). The listing is what
 * remembers it and hands it to the brand's own site, so the page's link to the
 * listing carries it on — the redirect's job before this was a page.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import {
  AD_UNIT_PARAM,
  adUnitParamOf,
  allow,
  formatPermit,
  formatProductSpec,
  formatServiceTerms,
  formatUnitPrice,
  IdSchema,
  PRODUCT_CARD_ACTION_FEATURE_KEYS,
  PRODUCT_CARD_ACTION_QUOTA_KEYS,
  PRODUCT_CARD_ACTIONS,
  productCardActionDecision,
  REVIEW_SORTS,
  stockAvailabilityOf,
  stockStatusInVocabulary,
  variantSelectable,
  withAdUnit,
  withTrafficSource,
  type Decision,
  type FeatureKey,
  type ProductCardAction,
  type ProductComment,
  type ReviewSort,
  type StockStatus,
} from '@jeiger/contracts';
import { Badge, buttonVariants, cn, formatMoney } from '@jeiger/ui';

import { AnalyticsViewBeacon } from '@/components/analytics/analytics-beacon';
import { SensitivePhoto } from '@/components/media/sensitive-photo';
import { ProductActions } from '@/components/products/product-actions';
import { ProductComments } from '@/components/products/product-comments';
import { ProductVariantPicker } from '@/components/products/product-variant-picker';
import { ReviewComposer } from '@/components/reviews/review-composer';
import { ReviewList } from '@/components/reviews/review-list';
import { business } from '@/lib/server/business';
import { canAll } from '@/lib/server/can';
import { myReview, reportReasons, reviewSummary, reviews } from '@/lib/server/content';
import { csrfToken } from '@/lib/server/csrf';
import {
  cardAvailability,
  cardCreateEventDenials,
  SIGNED_OUT_AVAILABILITY,
} from '@/lib/server/feed';
import {
  CREATE_PARAM,
  createEventReasons,
  occasionResumeOf,
  resumeOf,
} from '@/lib/create-event-view';
import { giftPayable } from '@/lib/server/gifts';
import { cachedImages } from '@/lib/server/media';
import { productById, productCommentReplies, productComments } from '@/lib/server/product-page';
import {
  productVariantView,
  VARIANT_PARAM,
  variantParamOf,
  variantPhotoOf,
} from '@/lib/product-variant-view';
import { hasSessionCookie } from '@/lib/server/session';
import { publicSiteUrl } from '@/lib/server/site';
import { businessBookPath } from '@/lib/services-view';

type Params = Promise<{ productId: string }>;
type Query = Promise<Record<string, string | string[] | undefined>>;

const REVIEW_PAGE_SIZE = 20;

export async function generateMetadata({ params }: { readonly params: Params }): Promise<Metadata> {
  const { productId } = await params;
  if (!IdSchema.safeParse(productId).success) return {};
  const product = await productById(productId);
  if (product === null) return { robots: { index: false, follow: false } };
  const shop = await business(product.businessId);
  return {
    title: shop === null ? product.name : `${product.name} · ${shop.name}`,
    ...(product.description === null ? {} : { description: product.description.slice(0, 160) }),
  };
}

export default async function ProductPage({
  params,
  searchParams,
}: {
  readonly params: Params;
  readonly searchParams: Query;
}): Promise<React.JSX.Element> {
  const [{ productId }, query] = await Promise.all([params, searchParams]);
  if (!IdSchema.safeParse(productId).success) notFound();

  const product = await productById(productId);
  if (product === null) notFound();

  const path = `/products/${product.id}`;
  const sort = toSort(query['sort']);
  const offset = toOffset(query['offset']);
  const unit = adUnitParamOf(query[AD_UNIT_PARAM]);
  // q1254: back from sign-in to the create flow a card's child started.
  const resume = resumeOf(query[CREATE_PARAM]) ?? occasionResumeOf(query[CREATE_PARAM]);
  // TASK-294 (`BIZ-12` C): the chosen combination is the address, `?variant=`.
  const variantView = productVariantView(
    product.variantAxes,
    product.variants,
    variantParamOf(query[VARIANT_PARAM]),
  );
  const chosen = variantView?.selected;
  const variantPhotoIds = [
    ...new Set(
      (product.variantAxes ?? [])
        .flatMap((axis) => axis.options.map((option) => option.imageId))
        .concat((product.variants ?? []).map((variant) => variant.imageId))
        .filter((id): id is string => id !== null && !product.images.includes(id)),
    ),
  ];

  const [t, locale, signedIn, csrf, shop, summary, page, comments, images] = await Promise.all([
    getTranslations('products'),
    getLocale(),
    hasSessionCookie(),
    csrfToken(),
    business(product.businessId),
    reviewSummary('product', product.id),
    reviews({ entityType: 'product', entityId: product.id, sort, limit: REVIEW_PAGE_SIZE, offset }),
    productComments(product.id),
    cachedImages([...product.images, ...variantPhotoIds]),
  ]);
  // A product whose listing is gone or hidden has nowhere to be bought.
  if (shop === null) notFound();

  const [mine, reviewReasons, commentReasons, availability, replies, reviewImages, payable, tFeed] =
    await Promise.all([
      signedIn ? myReview('product', product.id) : Promise.resolve(null),
      signedIn ? reportReasons('review') : Promise.resolve([]),
      signedIn && comments.open ? reportReasons('comment') : Promise.resolve([]),
      signedIn ? availabilityForViewer() : Promise.resolve(SIGNED_OUT_VIEWER),
      repliesOf(comments.items),
      cachedImages(page.items.flatMap((review) => review.mediaIds)),
      // TASK-193 (q1302): unknown (signed out, flag off, a failure) is `true`.
      signedIn ? giftPayable(product.businessId) : Promise.resolve(true),
      getTranslations('feed'),
    ]);

  // TASK-294: the chosen combination's photo leads, then the product's own.
  const variantPhoto = variantPhotoOf(product.variantAxes ?? [], chosen);
  const photos = [
    ...(variantPhoto === null ? [] : [variantPhoto]),
    ...product.images.filter((id) => id !== variantPhoto),
  ]
    .map((id) => images.get(id))
    .filter((image): image is NonNullable<typeof image> => image !== undefined);
  const [cover, ...rest] = photos;
  // With variants, the price and stock shown are the chosen combination's; with
  // none that can be bought, the product's own (its "from" price).
  const priceMinor = chosen === undefined ? product.priceMinor : chosen.priceMinor;
  // TASK-296 (`BIZ-12` E): a service is booked, never stocked, so its status is
  // said in the booking words ("Open", "Fully booked"), whatever was saved.
  const service = product.serviceTerms ?? null;
  const savedStock = chosen?.stockStatus ?? product.stockStatus;
  const stockStatus =
    service === null ? savedStock : stockStatusInVocabulary(savedStock, 'booking');
  const fromPrice = variantView !== null && chosen === undefined;
  const swatches = new Map(
    [...images].flatMap(([id, image]) =>
      image.sensitive ? [] : [[id, image.previewUrl] as const],
    ),
  );
  const signInHref = `/login?next=${encodeURIComponent(path)}`;
  const shopHref = withAdUnit(`/biz/${encodeURIComponent(shop.slug)}`, unit);
  const shareUrl = `${publicSiteUrl()}${withTrafficSource(path, 'share')}`;
  const visitUrl =
    product.url ?? (shop.website !== null && shop.website.length > 0 ? shop.website : null);

  return (
    <div className="flex flex-col gap-10">
      {/* `HOME-6`: one product view per visit, as the phone's product screen counts. */}
      <AnalyticsViewBeacon type="product.view" entityId={product.id} />

      <article className="grid gap-8 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-3">
          {cover === undefined ? (
            <div
              aria-hidden="true"
              className="jg-placeholder aspect-4/5 w-full rounded-card bg-surface-muted"
            />
          ) : (
            <SensitivePhoto sensitive={cover.sensitive} previewUrl={cover.previewUrl}>
              <img
                src={cover.url}
                srcSet={cover.srcSet}
                sizes="(min-width: 1024px) 55vw, 100vw"
                width={cover.width}
                height={cover.height}
                alt={product.name}
                data-slot="product-photo"
                className="w-full rounded-card bg-surface-muted object-cover"
              />
            </SensitivePhoto>
          )}
          {rest.length === 0 ? null : (
            <ul className="grid grid-cols-4 gap-2" aria-label={t('morePhotos')}>
              {rest.map((image) => (
                <li key={image.url}>
                  <SensitivePhoto sensitive={image.sensitive} previewUrl={image.previewUrl}>
                    <img
                      src={image.url}
                      srcSet={image.srcSet}
                      sizes="(min-width: 1024px) 12vw, 25vw"
                      width={image.width}
                      height={image.height}
                      alt=""
                      loading="lazy"
                      className="aspect-square w-full rounded-md bg-surface-muted object-cover"
                    />
                  </SensitivePhoto>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <Link
              href={shopHref as Route}
              data-slot="product-shop"
              className="text-sm font-medium underline underline-offset-4"
            >
              {shop.name}
            </Link>
            <h1 className="type-h1 text-pretty">{product.name}</h1>
            <div className="flex flex-wrap items-center gap-3">
              {/* TASK-296 (`BIZ-12` E): a service's line, "45 min · from ₱250". */}
              {service === null ? (
                <span className="type-price text-2xl" data-slot="product-price">
                  {priceMinor === null
                    ? t('priceOnRequest')
                    : fromPrice
                      ? t('fromPrice', { price: formatMoney(priceMinor, product.currency) })
                      : formatMoney(priceMinor, product.currency)}
                </span>
              ) : (
                <span className="type-price text-2xl" data-slot="product-service-terms">
                  {formatServiceTerms(service, priceMinor, product.currency, locale, {
                    from: t('service.from'),
                    minutes: t('service.minutes'),
                    hours: t('service.hours'),
                  })}
                </span>
              )}
              {/* TASK-293 (`BIZ-12` B): "₱24.19 / 100 g", computed, never stored. */}
              {product.unitPricing == null || priceMinor === null || service !== null ? null : (
                <span className="text-sm text-foreground-muted" data-slot="product-unit-price">
                  {formatUnitPrice(priceMinor, product.currency, product.unitPricing, locale)}
                </span>
              )}
              <Badge
                tone={stockAvailabilityOf(stockStatus) === 'available' ? 'success' : 'neutral'}
              >
                {t(`stock.${STOCK_KEYS[stockStatus]}`)}
              </Badge>
              {summary.aggregate.displayed && summary.aggregate.rating !== null ? (
                <a href="#reviews" className="text-sm underline underline-offset-4">
                  {t('ratingLine', {
                    rating: summary.aggregate.rating.toFixed(1),
                    n: summary.aggregate.reviewCount,
                  })}
                </a>
              ) : null}
            </div>
          </div>

          {/*
           * TASK-296: Book, where the listing's own Book button would be drawn
           * (`booking.takesAppointments`, the `appointments` attribute). The
           * book page asks the appointment mode itself and says when it is off.
           */}
          {service !== null && product.booking?.takesAppointments === true ? (
            <Link
              href={businessBookPath(product.booking.businessSlug) as Route}
              data-slot="product-book"
              className={cn(buttonVariants({ variant: 'primary' }), 'self-start')}
            >
              {t('service.book')}
            </Link>
          ) : null}

          {variantView === null ? null : (
            <ProductVariantPicker
              view={variantView}
              hrefOf={(variantId) =>
                withAdUnit(`${path}?${VARIANT_PARAM}=${encodeURIComponent(variantId)}`, unit)
              }
              swatches={swatches}
            />
          )}

          <ProductActions
            csrf={csrf}
            signedIn={signedIn}
            productId={product.id}
            productName={product.name}
            availability={availability.availability}
            createUnavailable={createEventReasons(availability.createDenials, (key) =>
              tFeed(`createUnavailable.${key}`),
            )}
            {...(signedIn && resume !== undefined ? { resume } : {})}
            {...(product.venueKind === undefined ? {} : { venueKind: product.venueKind })}
            share={{ url: shareUrl, appUrl: shareUrl }}
            visitUrl={visitUrl}
            signInHref={signInHref}
            {...(chosen === undefined ? {} : { variantId: chosen.id })}
            {...(!payable
              ? { giftUnavailable: tFeed('giftUnavailable') }
              : variantView !== null && (chosen === undefined || !variantSelectable(chosen))
                ? { giftUnavailable: t('variants.giftUnavailable') }
                : {})}
            initialLiked={product.liked ?? false}
            initialWished={product.wished ?? false}
            likeCount={product.likeCount ?? null}
          />

          {product.description === null ? null : (
            <section aria-labelledby="product-about" className="flex flex-col gap-2">
              <h2 id="product-about" className="type-h3">
                {t('about')}
              </h2>
              <p className="whitespace-pre-line text-foreground-muted">{product.description}</p>
            </section>
          )}

          {/*
           * TASK-292 (`BIZ-12`): the type's answered fields, in field order.
           * TASK-295: and a Permits line — kind and number, issuer beside it, never a proof.
           */}
          {(product.specs ?? []).length === 0 && (product.permits ?? []).length === 0 ? null : (
            <section
              aria-labelledby="product-specifications"
              className="flex flex-col gap-2"
              data-testid="product-specifications"
            >
              <h2 id="product-specifications" className="type-h3">
                {t('specifications')}
              </h2>
              <dl className="flex flex-col gap-1.5">
                {(product.specs ?? []).map((spec) => (
                  <div key={spec.key} className="grid gap-x-4 sm:grid-cols-[minmax(0,14rem)_1fr]">
                    <dt className="text-foreground-muted">{spec.label}</dt>
                    <dd>
                      {formatProductSpec(spec, locale, { yes: t('specYes'), no: t('specNo') })}
                    </dd>
                  </div>
                ))}
                {(product.permits ?? []).length === 0 ? null : (
                  <div
                    className="grid gap-x-4 sm:grid-cols-[minmax(0,14rem)_1fr]"
                    data-testid="product-permits"
                  >
                    <dt className="text-foreground-muted">{t('permits')}</dt>
                    <dd>
                      <ul className="flex flex-col gap-0.5">
                        {(product.permits ?? []).map((permit) => (
                          <li key={`${permit.kind}-${permit.number}`}>
                            {formatPermit(permit)}
                            <span className="text-foreground-muted"> · {permit.issuer}</span>
                          </li>
                        ))}
                      </ul>
                    </dd>
                  </div>
                )}
              </dl>
            </section>
          )}

          {product.tags.length === 0 ? null : (
            <ul className="flex flex-wrap gap-1.5" aria-label={t('tags')}>
              {product.tags.map((tag) => (
                <li key={tag}>
                  <Badge size="sm">{tag}</Badge>
                </li>
              ))}
            </ul>
          )}
        </div>
      </article>

      {/* A plain wrapper: `ReviewList` is itself the "Reviews" landmark (`#reviews-heading`),
          and a second section labelled by it is a duplicate landmark (axe). */}
      <div id="reviews" className="flex flex-col gap-6">
        {signedIn ? (
          <div id="write-review">
            <ReviewComposer
              csrf={csrf}
              entityType="product"
              entityId={product.id}
              existing={mine}
              returnTo={path}
              {...(product.ratingScaleMax === undefined
                ? {}
                : { scaleMax: product.ratingScaleMax })}
            />
          </div>
        ) : (
          <p className="text-sm text-foreground-muted">
            <Link href={signInHref as Route} className="underline underline-offset-4">
              {t('signInToReview')}
            </Link>
          </p>
        )}
        <ReviewList
          csrf={csrf}
          reviews={page.items}
          total={page.total}
          summary={summary}
          images={reviewImages}
          reportReasons={reviewReasons}
          signedIn={signedIn}
          myReviewId={mine?.id ?? null}
          sort={sort}
          basePath={path}
          locale={locale}
        />
      </div>

      <ProductComments
        csrf={csrf}
        productId={product.id}
        page={comments}
        replies={replies}
        signedIn={signedIn}
        signInHref={signInHref}
        reportReasons={commentReasons}
        locale={locale}
      />
    </div>
  );
}

/**
 * `HOME-3`'s actions as `can()` answers them for this viewer — the masonry
 * service's `actionsFor`, asked from the page: each action's own key and its
 * quota key (TASK-127: Meetup is marked Upgrade only once `events.per_month`
 * is used), in one never-consuming `canAll`.
 */
async function availabilityForViewer(): Promise<ViewerAvailability> {
  const keys = [
    ...new Set<FeatureKey>([
      ...Object.values(PRODUCT_CARD_ACTION_FEATURE_KEYS),
      ...Object.values(PRODUCT_CARD_ACTION_QUOTA_KEYS),
    ]),
  ];
  const decisions = await canAll(keys);
  const actions: Partial<Record<ProductCardAction, Decision>> = {};
  for (const action of PRODUCT_CARD_ACTIONS) {
    const key = PRODUCT_CARD_ACTION_FEATURE_KEYS[action];
    const quotaKey = PRODUCT_CARD_ACTION_QUOTA_KEYS[action];
    const own = key === undefined ? allow() : (decisions[key] ?? allow());
    actions[action] = productCardActionDecision(
      own,
      quotaKey === undefined ? undefined : decisions[quotaKey],
    );
  }
  return {
    availability: cardAvailability(actions),
    createDenials: cardCreateEventDenials(actions),
  };
}

/** The action bar's availability, and why a Create Event child is refused (q1254). */
interface ViewerAvailability {
  readonly availability: ReturnType<typeof cardAvailability>;
  readonly createDenials: ReturnType<typeof cardCreateEventDenials>;
}

/** Signed out there is nobody for `can()` to refuse, so nothing is disabled. */
const SIGNED_OUT_VIEWER: ViewerAvailability = {
  availability: SIGNED_OUT_AVAILABILITY,
  createDenials: {},
};

/**
 * Replies, two levels down (`product.comment_thread_max_depth` ships 2): the
 * replies of every top-level comment that has any, then of those replies.
 */
async function repliesOf(
  top: readonly ProductComment[],
): Promise<Record<string, readonly ProductComment[]>> {
  const out: Record<string, readonly ProductComment[]> = {};
  const first = await Promise.all(
    top
      .filter((comment) => comment.replyCount > 0)
      .map(async (comment) => [comment.id, await productCommentReplies(comment.id)] as const),
  );
  for (const [id, items] of first) out[id] = items;
  const second = await Promise.all(
    first
      .flatMap(([, items]) => items)
      .filter((comment) => comment.replyCount > 0)
      .map(async (comment) => [comment.id, await productCommentReplies(comment.id)] as const),
  );
  for (const [id, items] of second) out[id] = items;
  return out;
}

/** `STOCK_STATUSES`, each worded. Total, so a new status is a compile error here. */
const STOCK_KEYS = {
  in_stock: 'inStock',
  out_of_stock: 'outOfStock',
  preorder: 'preorder',
  discontinued: 'discontinued',
  open: 'open',
  limited_availability: 'limitedAvailability',
  fully_booked: 'fullyBooked',
  temporarily_closed: 'temporarilyClosed',
  opening_soon: 'openingSoon',
  permanently_closed: 'permanentlyClosed',
} as const satisfies Record<StockStatus, string>;

/** A hand-edited sort falls back rather than reaching the API to be refused. */
function toSort(value: string | string[] | undefined): ReviewSort {
  const first = Array.isArray(value) ? value[0] : value;
  return (REVIEW_SORTS as readonly string[]).includes(first ?? '')
    ? (first as ReviewSort)
    : 'default';
}

function toOffset(value: string | string[] | undefined): number {
  const first = Array.isArray(value) ? value[0] : value;
  const parsed = Number(first);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
}
