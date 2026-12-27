/**
 * A product, with every `HOME-3` card action as a real control.
 *
 * The screen a masonry card opens, and the one the `rate` action routes to
 * (with `?rate=1`, which opens the rating sheet at once).
 *
 * ## Laid out as a Pinterest Pin (owner, 2026-12-26, TASK-304)
 *
 * The photograph takes three quarters of the screen; right under it, Like,
 * Comment, Share, the meatball and Save; then the business, the name, the price
 * and two lines of the description, whose dropdown opens the rest with the
 * specifications; and below them an endless masonry of related products and
 * the businesses behind them. The page *is* the masonry list, with everything
 * above the grid as its header, so the related cards recycle like Home's.
 * Rate, Gift this, Create Event and Visit Site are in the meatball's sheet.
 *
 * ## Like, Wishlist and Rate are the viewer's own state (TASK-182, q1292)
 *
 * The product view carries `liked`, `wished`, `myRating`, `likeCount` and
 * `ratingScaleMax`, so the buttons start pressed or not, the like count is
 * people, and a second press takes it back (`PUT`/`DELETE`). Rate opens
 * `RatingSheet` — it used to send the person here and then offer nothing.
 *
 * ## `can()` decides what is offered, and this screen never reads a plan
 *
 * `PRODUCT_CARD_ACTION_FEATURE_KEYS` maps each gated action to its feature key,
 * and `gateAll` resolves them in one round trip. `Gate` then renders allow,
 * upgrade-prompt or nothing — which is the three-way split `gateOutcome`
 * defines, and the reason `flag`, `geo`, `mode` and `role` denials *hide*
 * rather than disable: a disabled button with no explanation advertises an
 * unreleased feature or names a country restriction.
 *
 * Create Event is the exception (owner, 2026-10-26, PRD §12 q1254, TASK-200):
 * everyone sees it and both its children, and a child refused for one of those
 * four is drawn disabled **with** its explanation (`cardCreateEventReasons`).
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { PixelRatio, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { Image } from 'expo-image';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as WebBrowser from 'expo-web-browser';
import {
  AD_UNIT_PARAM,
  PRODUCT_CARD_ACTION_FEATURE_KEYS,
  TRAFFIC_SOURCE_PARAM,
  gateOutcome,
  handoffUnitOf,
  occasionsForVenue,
  type Decision,
  type EventOccasion,
  type FeatureKey,
  type FeedProduct,
  type MasonryCard,
  type ProductCardAction,
  DEFAULT_RATING_SCALE_MAX,
  formatPermit,
  formatProductSpec,
  formatServiceTerms,
  formatUnitPrice,
  initialVariantSelection,
  stockStatusInVocabulary,
  variantFor,
  variantSelectable,
  type GateOutcome,
  type StockStatus,
} from '@jeiger/contracts';
import * as Haptics from 'expo-haptics';
import {
  Avatar,
  Badge,
  Button,
  formatMoney,
  GlassSurface,
  Icon,
  MasonryFeed,
  ProductCard,
  Sheet,
  useTheme,
  type IconName,
} from '@jeiger/ui-native';

import { BackButton } from '@/components/BackButton';
import { OCCASION_PLACEMENT } from '@/components/CardActionsSheet';
import { Gate } from '@/components/Gate';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { reportAdClick } from '@/lib/api/ads';
import { business, product, type ProductView } from '@/lib/api/discovery';
import { productComments } from '@/lib/api/product-comments';
import { giftCheckoutUrl } from '@/lib/api/gifts';
import {
  cardCreateEventReasons,
  cardForProduct,
  createEventDraft,
  rateProduct,
  recordProductAction,
  setProductLike,
  setProductWishlist,
  toFeedProduct,
  type CreateEventAction,
} from '@/lib/api/feed';
import { RatingSheet } from '@/components/RatingSheet';
import { CommentsSheet } from '@/components/products/CommentsSheet';
import { PhotoHero } from '@/components/products/PhotoHero';
import { VariantPicker } from '@/components/products/VariantPicker';
import { rememberAdHandoff, unitParams, visitUrlFor } from '@/lib/ad-handoff';
import { canAll } from '@/lib/can';
import { shareUrlFor } from '@/lib/deep-links';
import { businessBookPath } from '@/lib/services-routes';
import { columnWidthFor, columnsFor, gapFor } from '@/lib/masonry';
import { productPhotos, type ProductPhoto } from '@/lib/product-photos';
import { shareLink } from '@/lib/share';
import {
  relatedBusinesses,
  useMoreFromBusiness,
  useRelatedCards,
  type RelatedBusiness,
} from '@/lib/use-related-products';
import { useAnalyticsView } from '@/lib/use-analytics-view';

/** Whether a `Gate` with this outcome draws anything. */
const offered = (outcome: GateOutcome | undefined): boolean =>
  outcome !== undefined && outcome !== 'hide';

/** The gated actions, as feature keys. Ungated ones are not asked about. */
const GATED_KEYS = Object.values(PRODUCT_CARD_ACTION_FEATURE_KEYS) as readonly FeatureKey[];

/** The photograph's gap at each side, and the grid's: Pinterest's edge-to-edge hair. */
const HERO_INSET = 4;
const LIST_INSET = 8;
/** A description this short is already whole in its two lines. */
const SHORT_DESCRIPTION = 80;
/** A business's logo in its line: a 32pt circle on the densest phone. */
const LOGO_PIXELS = 128;

/** The business line's own fields. */
interface Shop {
  readonly slug: string;
  readonly name: string;
  readonly website: string | null;
  readonly logoUrl: string | undefined;
}

/** A related card's press, as Home's: a sponsored one is the advertiser's click. */
function openCard(card: MasonryCard): void {
  if (card.sponsored) reportAdClick(card.ad?.impressionId);
  router.push({
    pathname: '/products/[productId]',
    params: {
      productId: card.productId,
      [TRAFFIC_SOURCE_PARAM]: card.sponsored ? 'ad' : 'feed',
      ...unitParams(handoffUnitOf(card.ad)),
    },
  });
}

export default function ProductScreen() {
  const theme = useTheme();
  const {
    productId,
    [AD_UNIT_PARAM]: unitParam,
    rate: rateParam,
  } = useLocalSearchParams<{
    productId: string;
    [AD_UNIT_PARAM]?: string;
    /** `1` from the feed's Rate: open the rating sheet at once. */
    rate?: string;
  }>();
  // P89 · `HOME-6`: one product view per visit (`product.view`).
  useAnalyticsView('product.view', productId);

  const [item, setItem] = useState<ProductView | null>(null);
  // The viewer's own state (q1292), seeded from the product view.
  const [liked, setLiked] = useState(false);
  const [wished, setWished] = useState(false);
  const [likeCount, setLikeCount] = useState<number | null>(null);
  const [myRating, setMyRating] = useState<number | null>(null);
  const [rating, setRating] = useState(false);
  const [savingRating, setSavingRating] = useState(false);
  const [gates, setGates] = useState<Partial<Record<FeatureKey, GateOutcome>>>({});
  // q1254: why a Create Event child is refused outright, drawn under it.
  const [refusals, setRefusals] = useState<Partial<Record<CreateEventAction, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // q1290: Create Event expands to Create Meetup Event and Set Up a Date.
  const [creating, setCreating] = useState(false);
  // TASK-294 (`BIZ-12` C): the chosen combination's values, one per axis.
  const [selection, setSelection] = useState<(string | null)[]>([]);
  // TASK-304: the photographs (`null` until read), the business, and what is open.
  const [photos, setPhotos] = useState<readonly ProductPhoto[] | null>(null);
  const [shop, setShop] = useState<Shop | null>(null);
  const [commentCount, setCommentCount] = useState(0);
  const [commenting, setCommenting] = useState(false);
  const [more, setMore] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const rowCardWidth = Math.floor(Math.min(width * 0.36, 180));

  const read = useCallback(async (): Promise<void> => {
    if (productId === undefined) return;
    setError(null);

    try {
      // One round trip for every gate, which is what `can.ts`'s memo and
      // coalescing are for — a `Gate` per control resolving its own key would
      // be six requests for one screen.
      const [next, decisions] = await Promise.all([
        product(productId),
        canAll(GATED_KEYS).catch((): Partial<Record<FeatureKey, Decision>> => ({})),
      ]);
      // q987 · a sponsored press's unit id, for the listing's Website button.
      rememberAdHandoff(next.businessId, unitParam);
      setItem(next);
      setSelection(initialVariantSelection(next.variantAxes?.length ?? 0, next.variants ?? []));
      const outcomes: Partial<Record<FeatureKey, GateOutcome>> = {};
      for (const [key, decision] of Object.entries(decisions) as [FeatureKey, Decision][]) {
        outcomes[key] = gateOutcome(decision);
      }
      setLiked(next.liked ?? false);
      setWished(next.wished ?? false);
      setLikeCount(next.likeCount ?? null);
      setMyRating(next.myRating ?? null);
      setGates(outcomes);
      const meetup = decisions['event.create.meetup'];
      const date = decisions['event.create.date'];
      setRefusals(
        cardCreateEventReasons({
          ...(meetup === undefined ? {} : { 'create-meetup-event': meetup }),
          ...(date === undefined ? {} : { 'create-date-event': date }),
        }),
      );
    } catch (caught) {
      setError(describeError(caught));
    }
  }, [productId, unitParam]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  // The feed's Rate lands here with `?rate=1`.
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- a route param, read once per arrival
    if (rateParam === '1') setRating(true);
  }, [rateParam]);

  // The photographs: the chosen combination's first, then the product's own.
  const variantImage =
    item === null ? null : (variantFor(item.variants ?? [], selection)?.imageId ?? null);
  const imageKey =
    item === null
      ? null
      : [...(variantImage === null ? [] : [variantImage]), ...item.images].join(',');
  useEffect(() => {
    if (imageKey === null) return undefined;
    let live = true;
    const ids = imageKey === '' ? [] : imageKey.split(',');
    const readPhotos = async (): Promise<void> => {
      const next = await productPhotos(ids, PixelRatio.getPixelSizeForLayoutSize(width));
      if (live) setPhotos(next);
    };
    void readPhotos();
    return () => {
      live = false;
    };
  }, [imageKey, width]);

  // The business: its name and logo, and where Visit Site falls back to.
  const businessId = item?.businessId ?? null;
  useEffect(() => {
    if (businessId === null) return undefined;
    let live = true;
    const readShop = async (): Promise<void> => {
      const listing = await business(businessId);
      const logo =
        typeof listing.logoMediaId === 'string'
          ? (await productPhotos([listing.logoMediaId], LOGO_PIXELS))[0]?.url
          : undefined;
      if (!live) return;
      setShop({
        slug: listing.slug,
        name: listing.name,
        website: listing.website,
        logoUrl: logo,
      });
    };
    // A business that cannot be read leaves its line out; the product still stands.
    void readShop().catch(() => undefined);
    return () => {
      live = false;
    };
  }, [businessId]);

  // Below the product: its category's masonry, then everything else's.
  const related = useRelatedCards(item);
  const fromShop = useMoreFromBusiness(
    businessId,
    item?.id ?? null,
    PixelRatio.getPixelSizeForLayoutSize(rowCardWidth),
  );
  const columns = related.ladder === null ? 2 : columnsFor(related.ladder, width);
  const gap = gapFor(related.ladder, width);
  const columnWidth = columnWidthFor(related.ladder, width, columns);
  const relatedProducts = useMemo(
    () =>
      related.cards.map((card) =>
        toFeedProduct(card, PixelRatio.getPixelSizeForLayoutSize(columnWidth)),
      ),
    [columnWidth, related.cards],
  );
  const businesses = useMemo(
    () => (businessId === null ? [] : relatedBusinesses(related.cards, businessId)),
    [businessId, related.cards],
  );

  // The number beside the comment icon; the sheet reads the conversation itself.
  useEffect(() => {
    if (productId === undefined) return undefined;
    let live = true;
    const readCount = async (): Promise<void> => {
      const page = await productComments(productId);
      if (live) setCommentCount(page.total);
    };
    // A count that cannot be read is no count; the sheet says what went wrong.
    void readCount().catch(() => undefined);
    return () => {
      live = false;
    };
  }, [productId]);

  if (error !== null) {
    return (
      <Screen testID="product-screen">
        <ScreenHeader title="Product" />
        <ErrorState message={error} onRetry={() => void read()} />
      </Screen>
    );
  }

  if (item === null) {
    return (
      <Screen testID="product-screen">
        <ScreenHeader title="Product" />
        <Loading />
      </Screen>
    );
  }

  // TASK-294: with variants, the price, stock and unit price are the chosen
  // combination's; with none that can be bought, the product's ("from").
  const variantAxes = item.variantAxes ?? [];
  const variants = item.variants ?? [];
  const hasVariants = variantAxes.length > 0 && variants.length > 0;
  const chosen = hasVariants ? variantFor(variants, selection) : undefined;
  const priceMinor = chosen === undefined ? item.priceMinor : chosen.priceMinor;
  // TASK-296 (`BIZ-12` E): a service is booked, never stocked — its status in
  // the booking words, its line "45 min · from ₱250", and Book.
  const service = item.serviceTerms ?? null;
  const savedStock = chosen?.stockStatus ?? item.stockStatus;
  const stockStatus =
    service === null ? savedStock : stockStatusInVocabulary(savedStock, 'booking');
  const booking = service === null ? undefined : item.booking;
  const giftBlocked = hasVariants && (chosen === undefined || !variantSelectable(chosen));

  /** The phone's share sheet; counted once the person has sent it. */
  const share = async (id: string, name: string, url: string | null): Promise<void> => {
    if (url === null) {
      setNotice('That link could not be built.');
      return;
    }
    try {
      if (await shareLink(url, name)) await recordProductAction(id, { type: 'share' });
    } catch (caught) {
      setNotice(describeError(caught));
    }
  };

  /** `HOME-2`'s Visit Site, in the system browser. The count never holds the page back. */
  const visit = async (id: string, url: string | null): Promise<void> => {
    if (url === null) {
      setNotice('This business has not listed a website.');
      return;
    }
    void recordProductAction(id, { type: 'visit' }).catch(() => undefined);
    await WebBrowser.openBrowserAsync(url).catch(() => undefined);
  };

  const visitUrl = item.url ?? shop?.website ?? null;
  const openShop = (): void => {
    setMore(false);
    router.push({ pathname: '/biz/[slug]', params: { slug: shop?.slug ?? item.businessId } });
  };

  /**
   * A real toggle (q1292): optimistic, `PUT` on and `DELETE` off, reverted on
   * failure, with a selection tick. The like count is the server's answer.
   */
  const toggle = async (kind: 'like' | 'wishlist'): Promise<void> => {
    const was = kind === 'like' ? liked : wished;
    const set = kind === 'like' ? setLiked : setWished;
    set(!was);
    void Haptics.selectionAsync().catch(() => undefined);
    try {
      if (kind === 'like') {
        const answer = await setProductLike(item.id, !was);
        setLikeCount(answer.likeCount);
        setNotice(answer.liked ? 'Liked.' : 'Like removed.');
      } else {
        const answer =
          chosen === undefined
            ? await setProductWishlist(item.id, !was)
            : await setProductWishlist(item.id, !was, chosen.id);
        setNotice(answer.wished ? 'Saved to your wishlist.' : 'Removed from your wishlist.');
      }
    } catch (caught) {
      set(was);
      setNotice(describeError(caught));
    }
  };

  const saveRating = async (value: number): Promise<void> => {
    setSavingRating(true);
    try {
      const answer = await rateProduct(item.id, value);
      setMyRating(answer.myRating);
      setRating(false);
      setMore(false);
      setNotice('Thanks — your rating was saved.');
    } catch (caught) {
      setNotice(describeError(caught));
    } finally {
      setSavingRating(false);
    }
  };

  /** TASK-251b (q1479): Host a Party / Get a Friendly Game Going — a Meetup draft, then its screen. */
  const occasionDraft = async (occasion: EventOccasion): Promise<void> => {
    try {
      const created = await createEventDraft({
        fromProductId: item.id,
        type: 'meetup',
        ...(chosen === undefined ? {} : { variantId: chosen.id }),
      });
      router.push({ pathname: '/events/occasion', params: { draftId: created.id, occasion } });
    } catch (caught) {
      setNotice(describeError(caught));
    }
  };

  const draft = async (type: 'meetup' | 'date'): Promise<void> => {
    // PRD §12 q450: a Date Event asks who it is with before the draft exists.
    if (type === 'date') {
      router.push({
        pathname: '/events/date-with',
        params: { productId: item.id, ...(chosen === undefined ? {} : { variantId: chosen.id }) },
      });
      return;
    }
    try {
      const created = await createEventDraft({
        fromProductId: item.id,
        type,
        ...(chosen === undefined ? {} : { variantId: chosen.id }),
      });
      router.push({ pathname: '/events/new', params: { draftId: created.id } });
    } catch (caught) {
      setNotice(describeError(caught));
    }
  };

  const ratingSheet = (
    <RatingSheet
      // A fresh sheet per opening, starting from the saved rating.
      key={rating ? `open-${myRating ?? 'none'}` : 'closed'}
      open={rating}
      productName={item.name}
      scaleMax={item.ratingScaleMax ?? DEFAULT_RATING_SCALE_MAX}
      initialRating={myRating}
      saving={savingRating}
      onSave={(value) => void saveRating(value)}
      onClose={() => setRating(false)}
    />
  );

  const onRelated = (action: ProductCardAction, pressed: FeedProduct): void => {
    const card = cardForProduct(related.cards, relatedProducts, pressed);
    if (card === undefined) return;
    if (action === 'share') void share(card.productId, card.name, card.share.url);
    else if (action === 'visit') {
      if (card.sponsored) reportAdClick(card.ad?.impressionId);
      void visit(card.productId, visitUrlFor(card));
    } else openCard(card);
  };

  const hasDetails = (item.specs ?? []).length > 0 || (item.permits ?? []).length > 0;
  const description = item.description ?? '';
  const expandable =
    hasDetails ||
    item.tags.length > 0 ||
    description.length > SHORT_DESCRIPTION ||
    /\n/u.test(description);

  const header = (
    <View style={{ gap: theme.space[3], paddingBottom: theme.space[2] }}>
      {/* The list pads its header by what is left of its inset after half a gutter. */}
      <View style={{ marginHorizontal: HERO_INSET - Math.max(0, LIST_INSET - gap / 2) }}>
        <PhotoHero
          photos={photos ?? []}
          loading={photos === null}
          name={item.name}
          inset={HERO_INSET}
        />
      </View>

      <View
        style={{ flexDirection: 'row', alignItems: 'center', paddingRight: theme.space[2] }}
        testID="product-actions"
      >
        <RowAction
          icon="heart"
          label={liked ? 'Liked' : 'Like'}
          on={liked}
          count={likeCount ?? 0}
          countID="product-like-count"
          onPress={() => void toggle('like')}
          testID="product-like"
        />
        <RowAction
          icon="message-circle"
          label="Comments"
          count={commentCount}
          countID="product-comment-count"
          onPress={() => setCommenting(true)}
          testID="product-comment"
        />
        <RowAction
          icon="share-2"
          label="Share"
          onPress={() => void share(item.id, item.name, shareUrlFor(`/products/${item.id}`))}
          testID="product-share"
        />
        <RowAction
          icon="more-horizontal"
          label="More actions"
          onPress={() => setMore(true)}
          testID="product-more"
        />
        <View style={{ flex: 1 }} />
        <Button
          variant={wished ? 'secondary' : 'primary'}
          accessibilityLabel={wished ? 'In your wishlist' : 'Save to wishlist'}
          onPress={() => void toggle('wishlist')}
          style={{ alignSelf: 'center' }}
          testID="product-wishlist"
        >
          {wished ? 'Saved' : 'Save'}
        </Button>
      </View>

      <View style={{ gap: theme.space[3], paddingHorizontal: theme.space[2] }}>
        {notice === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
            testID="product-notice"
          >
            {notice}
          </Text>
        )}

        {shop === null ? null : (
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={`${shop.name}, open the business`}
            onPress={openShop}
            style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}
            testID="product-business"
          >
            <Avatar
              name={shop.name}
              size="sm"
              {...(shop.logoUrl === undefined ? {} : { src: shop.logoUrl })}
            />
            <Text
              numberOfLines={1}
              style={{
                ...theme.type.bodySm,
                fontFamily: theme.fonts.body.semibold,
                color: theme.colors.foreground,
                flexShrink: 1,
              }}
            >
              {shop.name}
            </Text>
          </Pressable>
        )}

        <Text
          accessibilityRole="header"
          style={{ ...theme.type.h3, color: theme.colors.foreground }}
        >
          {item.name}
        </Text>

        <View style={{ gap: theme.space[1] }}>
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: theme.space[2],
            }}
          >
            <Text
              testID={service === null ? 'product-price' : 'product-service-terms'}
              style={{ ...theme.type.price, color: theme.colors.foreground }}
            >
              {/* Integer minor units, formatted through `Intl` — CLAUDE.md
                  forbids float money, and the card does the same. */}
              {service !== null
                ? formatServiceTerms(service, priceMinor, item.currency, deviceLocale())
                : priceMinor === null
                  ? 'Price on request'
                  : hasVariants && chosen === undefined
                    ? `from ${formatMoney(priceMinor, item.currency)}`
                    : formatMoney(priceMinor, item.currency)}
            </Text>
            <Badge size="sm">{STOCK_LABELS[stockStatus]}</Badge>
            {item.featured ? (
              <Badge tone="ember" size="sm">
                Featured
              </Badge>
            ) : null}
          </View>
          {/* TASK-293 (`BIZ-12` B): "₱24.19 / 100 g", computed, never stored. */}
          {item.unitPricing == null || priceMinor === null || service !== null ? null : (
            <Text
              testID="product-unit-price"
              style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
            >
              {formatUnitPrice(priceMinor, item.currency, item.unitPricing, deviceLocale())}
            </Text>
          )}
        </View>

        {description === '' && !expandable ? null : (
          <View style={{ gap: theme.space[2] }}>
            {description === '' ? null : (
              <Text
                selectable={expanded}
                {...(expanded ? {} : { numberOfLines: 2 })}
                style={{ ...theme.type.body, color: theme.colors.foregroundMuted }}
                testID="product-description"
              >
                {description}
              </Text>
            )}
            {expanded ? (
              <>
                {hasDetails ? (
                  <View style={{ gap: theme.space[2] }} testID="product-specifications">
                    <Text
                      accessibilityRole="header"
                      style={{ ...theme.type.title, color: theme.colors.foreground }}
                    >
                      Specifications
                    </Text>
                    {(item.specs ?? []).map((spec) => (
                      <View
                        key={spec.key}
                        style={{ flexDirection: 'row', gap: theme.space[3] }}
                        testID={`product-spec-${spec.key}`}
                      >
                        <Text
                          style={{
                            ...theme.type.bodySm,
                            color: theme.colors.foregroundMuted,
                            flex: 2,
                          }}
                        >
                          {spec.label}
                        </Text>
                        <Text
                          style={{ ...theme.type.bodySm, color: theme.colors.foreground, flex: 3 }}
                        >
                          {formatProductSpec(spec, deviceLocale(), { yes: 'Yes', no: 'No' })}
                        </Text>
                      </View>
                    ))}
                    {(item.permits ?? []).length === 0 ? null : (
                      <View
                        style={{ flexDirection: 'row', gap: theme.space[3] }}
                        testID="product-permits"
                      >
                        <Text
                          style={{
                            ...theme.type.bodySm,
                            color: theme.colors.foregroundMuted,
                            flex: 2,
                          }}
                        >
                          Permits
                        </Text>
                        <View style={{ flex: 3, gap: theme.space[1] }}>
                          {(item.permits ?? []).map((permit) => (
                            <Text
                              key={`${permit.kind}-${permit.number}`}
                              accessibilityLabel={`${formatPermit(permit)}, ${permit.issuer}`}
                              style={{ ...theme.type.bodySm, color: theme.colors.foreground }}
                              testID={`product-permit-${permit.kind}`}
                            >
                              {formatPermit(permit)}
                            </Text>
                          ))}
                        </View>
                      </View>
                    )}
                  </View>
                ) : null}
                {item.tags.length === 0 ? null : (
                  <View
                    style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}
                    testID="product-tags"
                  >
                    {item.tags.map((tag) => (
                      <Badge key={tag} size="sm">
                        {tag}
                      </Badge>
                    ))}
                  </View>
                )}
              </>
            ) : null}
            {expandable ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                accessibilityLabel={expanded ? 'Show less' : 'Show more'}
                onPress={() => setExpanded((open) => !open)}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  alignSelf: 'flex-start',
                  gap: theme.space[1],
                  minHeight: theme.control.hitTarget,
                }}
                testID="product-description-toggle"
              >
                <Text
                  style={{
                    ...theme.type.bodySm,
                    fontFamily: theme.fonts.body.bold,
                    color: theme.colors.foreground,
                  }}
                >
                  {expanded ? 'Show less' : 'Show more'}
                </Text>
                <Icon
                  name={expanded ? 'chevron-up' : 'chevron-down'}
                  size={theme.space[4]}
                  color={theme.colors.foreground}
                />
              </Pressable>
            ) : null}
          </View>
        )}

        {/*
         * TASK-296: Book, where the listing's own Book button would be drawn
         * (`booking.takesAppointments`, the `appointments` attribute); the
         * book screen asks the appointment mode and says when it is off.
         */}
        {booking?.takesAppointments === true ? (
          <Button
            fullWidth
            iconLeft={<Icon name="calendar" size={16} color={theme.colors.brandForeground} />}
            onPress={() => router.push(businessBookPath(booking.businessSlug))}
            testID="product-book"
          >
            Book
          </Button>
        ) : null}

        {hasVariants ? (
          <GlassSurface>
            <VariantPicker
              axes={variantAxes}
              variants={variants}
              selection={selection}
              onSelect={setSelection}
            />
            {chosen === undefined ? (
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                No option is available right now.
              </Text>
            ) : null}
          </GlassSurface>
        ) : null}
      </View>

      {fromShop.length === 0 ? null : (
        <RelatedRow title={`More from ${shop?.name ?? 'this business'}`} testID="product-from-shop">
          {fromShop.map((other) => (
            <ProductCard
              key={other.id}
              product={other}
              width={rowCardWidth}
              testID="from-shop-card"
              onAction={(action) => {
                if (action === 'share') {
                  void share(other.id, other.name, shareUrlFor(`/products/${other.id}`));
                } else if (action === 'visit') void visit(other.id, shop?.website ?? null);
                else {
                  router.push({
                    pathname: '/products/[productId]',
                    params: { productId: other.id },
                  });
                }
              }}
            />
          ))}
        </RelatedRow>
      )}

      {businesses.length === 0 ? null : (
        <RelatedRow title="Related businesses" testID="product-related-businesses">
          {businesses.map((entry) => (
            <BusinessTile key={entry.slug} business={entry} width={rowCardWidth} />
          ))}
        </RelatedRow>
      )}

      {related.cards.length === 0 ? null : (
        <SectionTitle testID="product-more-to-explore">More to explore</SectionTitle>
      )}
    </View>
  );

  return (
    <Screen testID="product-screen">
      <MasonryFeed
        products={relatedProducts}
        columns={columns}
        gap={gap}
        padding={LIST_INSET}
        paddingTop={0}
        paddingBottom={insets.bottom + theme.space[6]}
        header={header}
        footer={related.loading ? <Loading testID="related-loading" /> : null}
        onEndReached={related.loadMore}
        onAction={onRelated}
        keyOf={(entry, index) =>
          related.cards[index]?.ad?.impressionId ?? `${entry.id}:${String(index)}`
        }
        testID="product-scroll"
      />

      <FloatingBack />

      <Sheet
        open={more}
        onClose={() => setMore(false)}
        title={item.name}
        {...(shop === null ? {} : { description: shop.name })}
        testID="product-more-sheet"
      >
        <View style={{ gap: theme.space[2] }}>
          <Button
            variant="secondary"
            fullWidth
            accessibilityLabel={myRating === null ? 'Rate' : `Your rating: ${myRating}`}
            iconLeft={<Icon name="star" size={16} color={theme.colors.foreground} />}
            onPress={() => setRating(true)}
            testID="product-rate"
          >
            {myRating === null ? 'Rate' : `Your rating: ${myRating}`}
          </Button>

          {/* q1290: one Create Event; each child keeps its own gate and upgrade
            message. q1254: a child refused outright is drawn disabled with its
            reason, so Create Event shows whenever either child has an answer. */}
          {offered(gates['event.create.meetup']) ||
          offered(gates['event.create.date']) ||
          Object.keys(refusals).length > 0 ? (
            <Button
              variant="secondary"
              fullWidth
              expanded={creating}
              iconLeft={<Icon name="calendar-plus" size={16} color={theme.colors.foreground} />}
              iconRight={
                <Icon
                  name={creating ? 'chevron-down' : 'chevron-right'}
                  size={16}
                  color={theme.colors.foregroundSubtle}
                />
              }
              onPress={() => setCreating((open) => !open)}
              testID="product-create-event"
            >
              Create Event
            </Button>
          ) : null}

          {creating ? (
            <>
              {refusals['create-meetup-event'] === undefined ? (
                <Gate
                  outcome={gates['event.create.meetup']}
                  upgradeMessage="Creating Meetup Events needs a different plan."
                  testID="gate-meetup"
                >
                  <Button
                    variant="secondary"
                    fullWidth
                    onPress={() => {
                      setMore(false);
                      void draft('meetup');
                    }}
                    testID="product-meetup"
                  >
                    Create Meetup Event
                  </Button>
                </Gate>
              ) : (
                <RefusedChild
                  label="Create Meetup Event"
                  reason={refusals['create-meetup-event']}
                  variant="secondary"
                  testID="product-meetup"
                />
              )}

              {refusals['create-date-event'] === undefined ? (
                <Gate
                  outcome={gates['event.create.date']}
                  upgradeMessage="Creating Date Events needs a different plan."
                  testID="gate-date"
                >
                  <Button
                    variant="uv"
                    fullWidth
                    onPress={() => {
                      setMore(false);
                      void draft('date');
                    }}
                    testID="product-date"
                  >
                    Set Up a Date
                  </Button>
                </Gate>
              ) : (
                <RefusedChild
                  label="Set Up a Date"
                  reason={refusals['create-date-event']}
                  variant="uv"
                  testID="product-date"
                />
              )}

              {/* TASK-251b: a venue's entries, under Create Meetup Event's gate. */}
              {occasionsForVenue(item.venueKind).map((occasion) => {
                const { label, icon } = OCCASION_PLACEMENT[occasion];
                return refusals['create-meetup-event'] === undefined ? (
                  <Gate
                    key={occasion}
                    outcome={gates['event.create.meetup']}
                    upgradeMessage="Creating Meetup Events needs a different plan."
                    testID={`gate-${occasion}`}
                  >
                    <Button
                      variant="secondary"
                      fullWidth
                      iconLeft={<Icon name={icon} size={16} color={theme.colors.foreground} />}
                      onPress={() => {
                        setMore(false);
                        void occasionDraft(occasion);
                      }}
                      testID={`product-occasion-${occasion}`}
                    >
                      {label}
                    </Button>
                  </Gate>
                ) : (
                  <RefusedChild
                    key={occasion}
                    label={label}
                    reason={refusals['create-meetup-event']}
                    variant="secondary"
                    testID={`product-occasion-${occasion}`}
                  />
                );
              })}
            </>
          ) : null}

          <Gate
            outcome={gates['gift.send']}
            upgradeMessage="Gifting needs a different plan."
            testID="gate-gift"
          >
            <Button
              variant="secondary"
              fullWidth
              // TASK-294: a combination that cannot be bought cannot be gifted.
              disabled={giftBlocked}
              // P76 · `HOME-5`: opens the web checkout in the system browser;
              // the phone takes no card for a gift (PRD §12 q474, q688). It
              // carries the chosen combination, which the API prices (TASK-294).
              onPress={() => {
                setMore(false);
                void WebBrowser.openBrowserAsync(
                  giftCheckoutUrl(String(productId), null, chosen?.id ?? null),
                ).then(() =>
                  setNotice(
                    'Finished paying? Your gift appears under Profile ▸ Gifts ▸ Gifts you sent.',
                  ),
                );
              }}
              testID="product-gift"
            >
              Gift this
            </Button>
          </Gate>

          {visitUrl === null ? null : (
            <Button
              variant="secondary"
              fullWidth
              iconLeft={<Icon name="external-link" size={16} color={theme.colors.foreground} />}
              onPress={() => {
                setMore(false);
                void visit(item.id, visitUrl);
              }}
              testID="product-visit"
            >
              Visit site
            </Button>
          )}
          {shop === null ? null : (
            <Button
              variant="secondary"
              fullWidth
              iconLeft={<Icon name="building-2" size={16} color={theme.colors.foreground} />}
              onPress={openShop}
              testID="product-open-business"
            >
              {`See ${shop.name}`}
            </Button>
          )}
        </View>
        {/* Inside the open sheet: iOS will not raise a second sheet beside one. */}
        {more ? ratingSheet : null}
      </Sheet>
      {more ? null : ratingSheet}

      {commenting ? (
        <CommentsSheet
          productId={item.id}
          onClose={() => setCommenting(false)}
          onTotal={setCommentCount}
        />
      ) : null}
    </Screen>
  );
}

/** The back button over the photograph, held in place while the page scrolls. */
function FloatingBack() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: 'absolute',
        top: insets.top + theme.space[2],
        left: insets.left + theme.space[3],
      }}
    >
      <BackButton floating />
    </View>
  );
}

/** One icon under the photograph, with its count beside it when there is one. */
function RowAction({
  icon,
  label,
  onPress,
  testID,
  on = false,
  count = 0,
  countID,
}: {
  readonly icon: IconName;
  readonly label: string;
  readonly onPress: () => void;
  readonly testID: string;
  readonly on?: boolean;
  readonly count?: number;
  readonly countID?: string;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      {...(count === 0 ? {} : { accessibilityValue: { text: String(count) } })}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: theme.space[2],
        minWidth: theme.space[12],
        minHeight: theme.space[12],
        paddingHorizontal: theme.space[2],
        opacity: pressed ? theme.opacity.muted : 1,
      })}
    >
      <Icon
        name={icon}
        size={theme.space[6]}
        strokeWidth={2}
        color={on ? theme.colors.brand : theme.colors.foreground}
        fill={on ? theme.colors.brand : 'none'}
      />
      {count === 0 ? null : (
        <Text
          {...(countID === undefined ? {} : { testID: countID })}
          style={{
            ...theme.type.bodySm,
            fontFamily: theme.fonts.body.semibold,
            color: theme.colors.foreground,
          }}
        >
          {count}
        </Text>
      )}
    </Pressable>
  );
}

function SectionTitle({ children, testID }: { children: string; testID?: string }) {
  const theme = useTheme();
  return (
    <Text
      accessibilityRole="header"
      {...(testID === undefined ? {} : { testID })}
      style={{
        ...theme.type.title,
        color: theme.colors.foreground,
        paddingHorizontal: theme.space[2],
        paddingTop: theme.space[3],
      }}
    >
      {children}
    </Text>
  );
}

function RelatedRow({
  title,
  testID,
  children,
}: {
  readonly title: string;
  readonly testID: string;
  readonly children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.space[2] }} testID={testID}>
      <SectionTitle>{title}</SectionTitle>
      <ScrollView
        horizontal
        nestedScrollEnabled
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.space[2], paddingHorizontal: theme.space[1] }}
      >
        {children}
      </ScrollView>
    </View>
  );
}

function BusinessTile({
  business: entry,
  width,
}: {
  readonly business: RelatedBusiness;
  readonly width: number;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${entry.name}, open the business`}
      onPress={() => router.push({ pathname: '/biz/[slug]', params: { slug: entry.slug } })}
      testID={`related-business-${entry.slug}`}
      style={{ width, gap: theme.space[2] }}
    >
      <Image
        source={entry.imageUrl === undefined ? null : { uri: entry.imageUrl }}
        contentFit="cover"
        accessible={false}
        style={{
          width,
          height: width,
          borderRadius: theme.radius.card,
          backgroundColor: theme.colors.surfaceMuted,
        }}
      />
      <Text
        numberOfLines={2}
        style={{
          ...theme.type.bodySm,
          fontFamily: theme.fonts.body.semibold,
          color: theme.colors.foreground,
          paddingHorizontal: theme.space[1],
        }}
      >
        {entry.name}
      </Text>
    </Pressable>
  );
}

/**
 * A Create Event child `can()` refused outright (q1254): drawn, explained and
 * inert — never hidden, never a press that silently fails.
 */
function RefusedChild({
  label,
  reason,
  variant,
  testID,
}: {
  readonly label: string;
  readonly reason: string;
  readonly variant: 'secondary' | 'uv';
  readonly testID: string;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.space[1] }}>
      <Button
        variant={variant}
        fullWidth
        disabled
        accessibilityLabel={`${label} — ${reason}`}
        testID={testID}
      >
        {label}
      </Button>
      <Text
        style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}
        testID={`${testID}-reason`}
      >
        {reason}
      </Text>
    </View>
  );
}

/**
 * Each stock status as the web words it (`products.stock.*`), so the phone no
 * longer shows the raw key. Total: a new status is a compile error here.
 */
const STOCK_LABELS = {
  in_stock: 'In stock',
  out_of_stock: 'Out of stock',
  preorder: 'Pre-order',
  discontinued: 'No longer sold',
  open: 'Open',
  limited_availability: 'Limited availability',
  fully_booked: 'Fully booked',
  temporarily_closed: 'Temporarily closed',
  opening_soon: 'Opening soon',
  permanently_closed: 'Permanently closed',
} as const satisfies Record<StockStatus, string>;

/** The device's locale for a specification's number and date; English when Intl cannot say. */
function deviceLocale(): string {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return 'en';
  }
}
