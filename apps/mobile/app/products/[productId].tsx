/**
 * A product, with every `HOME-3` card action as a real control.
 *
 * The screen a masonry card opens, and the one the `rate` action routes to
 * (with `?rate=1`, which opens the rating sheet at once).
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

import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import {
  AD_UNIT_PARAM,
  PRODUCT_CARD_ACTION_FEATURE_KEYS,
  gateOutcome,
  occasionsForVenue,
  type Decision,
  type EventOccasion,
  type FeatureKey,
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
import { Badge, Button, formatMoney, GlassSurface, Icon, useTheme } from '@jeiger/ui-native';

import { OCCASION_PLACEMENT } from '@/components/CardActionsSheet';
import { Gate } from '@/components/Gate';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { product, type ProductView } from '@/lib/api/discovery';
import { giftCheckoutUrl } from '@/lib/api/gifts';
import {
  cardCreateEventReasons,
  createEventDraft,
  rateProduct,
  recordProductAction,
  setProductLike,
  setProductWishlist,
  type CreateEventAction,
} from '@/lib/api/feed';
import { RatingSheet } from '@/components/RatingSheet';
import { VariantPicker } from '@/components/products/VariantPicker';
import { rememberAdHandoff } from '@/lib/ad-handoff';
import { canAll } from '@/lib/can';
import { shareUrlFor } from '@/lib/deep-links';
import { businessBookPath } from '@/lib/services-routes';
import { useAnalyticsView } from '@/lib/use-analytics-view';

/** Whether a `Gate` with this outcome draws anything. */
const offered = (outcome: GateOutcome | undefined): boolean =>
  outcome !== undefined && outcome !== 'hide';

/** The gated actions, as feature keys. Ungated ones are not asked about. */
const GATED_KEYS = Object.values(PRODUCT_CARD_ACTION_FEATURE_KEYS) as readonly FeatureKey[];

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

  const act = async (run: () => Promise<void>, message: string): Promise<void> => {
    try {
      await run();
      setNotice(message);
    } catch (caught) {
      setNotice(describeError(caught));
    }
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

  return (
    <Screen scroll insetBottom testID="product-screen">
      <ScreenHeader title={item.name} />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        <GlassSurface>
          <View style={{ gap: theme.space[2] }}>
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
            {/* TASK-293 (`BIZ-12` B): "₱24.19 / 100 g", computed, never stored. */}
            {item.unitPricing == null || priceMinor === null || service !== null ? null : (
              <Text
                testID="product-unit-price"
                style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
              >
                {formatUnitPrice(priceMinor, item.currency, item.unitPricing, deviceLocale())}
              </Text>
            )}
            {item.description === null ? null : (
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                {item.description}
              </Text>
            )}
            <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
              <Badge size="sm">{STOCK_LABELS[stockStatus]}</Badge>
              {item.featured ? (
                <Badge tone="ember" size="sm">
                  Featured
                </Badge>
              ) : null}
            </View>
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
          </View>
        </GlassSurface>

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

        {/*
         * TASK-292 (`BIZ-12`): the type's answered fields, in field order.
         * TASK-295: and a Permits line — kind and number, never a proof.
         */}
        {(item.specs ?? []).length === 0 && (item.permits ?? []).length === 0 ? null : (
          <GlassSurface>
            <View style={{ gap: theme.space[2] }} testID="product-specifications">
              <Text
                accessibilityRole="header"
                style={{ ...theme.type.h3, color: theme.colors.foreground }}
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
                    style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted, flex: 2 }}
                  >
                    {spec.label}
                  </Text>
                  <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground, flex: 3 }}>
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
                    style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted, flex: 2 }}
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
          </GlassSurface>
        )}

        <View style={{ gap: theme.space[2] }}>
          <Button
            fullWidth
            accessibilityLabel={liked ? 'Liked' : 'Like'}
            iconLeft={
              <Icon
                name="heart"
                size={16}
                color={theme.colors.brandForeground}
                fill={liked ? theme.colors.brandForeground : 'none'}
              />
            }
            onPress={() => void toggle('like')}
            testID="product-like"
          >
            {liked ? 'Liked' : 'Like'}
          </Button>
          {likeCount === null ? null : (
            <Text
              style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
              testID="product-like-count"
            >
              {likeCount === 0
                ? 'No likes yet'
                : `${likeCount} ${likeCount === 1 ? 'like' : 'likes'}`}
            </Text>
          )}

          <Button
            variant="secondary"
            fullWidth
            accessibilityLabel={wished ? 'In your wishlist' : 'Save to wishlist'}
            iconLeft={
              <Icon
                name="bookmark"
                size={16}
                color={theme.colors.foreground}
                fill={wished ? theme.colors.foreground : 'none'}
              />
            }
            onPress={() => void toggle('wishlist')}
            testID="product-wishlist"
          >
            {wished ? 'In your wishlist' : 'Save to wishlist'}
          </Button>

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

          <Button
            variant="secondary"
            fullWidth
            onPress={() =>
              void act(
                () => recordProductAction(item.id, { type: 'share' }),
                shareUrlFor(`/products/${item.id}`) ?? 'Could not build a link.',
              )
            }
            testID="product-share"
          >
            Share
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
                    onPress={() => void draft('meetup')}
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
                    onPress={() => void draft('date')}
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
                      onPress={() => void occasionDraft(occasion)}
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
              onPress={() =>
                void WebBrowser.openBrowserAsync(
                  giftCheckoutUrl(String(productId), null, chosen?.id ?? null),
                ).then(() =>
                  setNotice(
                    'Finished paying? Your gift appears under Profile ▸ Gifts ▸ Gifts you sent.',
                  ),
                )
              }
              testID="product-gift"
            >
              Gift this
            </Button>
          </Gate>
        </View>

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

        {notice === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
            testID="product-notice"
          >
            {notice}
          </Text>
        )}
      </View>
    </Screen>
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
