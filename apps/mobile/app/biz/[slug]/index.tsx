/**
 * A business listing (`BIZ-5`, `BIZ-6`).
 *
 * Reached by slug, because that is what a deep link carries:
 * `https://jeiger.com/biz/nori-ramen` and `jeiger://biz/nori-ramen` both land
 * here, and `GET /businesses/:idOrSlug` takes either.
 *
 * ## Open/closed is a field, not a computation
 *
 * `GET /businesses/:idOrSlug/hours` resolves the state server-side against the
 * listing's timezone, its dated overrides and its approved closures. That is
 * the whole reason it is a separate read from the listing: the listing is
 * cacheable and the state is not.
 *
 * A phone computing it from a weekly grid would be wrong for anyone
 * travelling — which, on a local discovery app, is a large share of the people
 * looking — and `openState` is deliberately **null** when no timezone is known,
 * which is not the same as closed.
 *
 * ## Every action here is a real one, and each one is honest about what it does
 *
 * Call, directions and the website open the OS's own handler, because that is
 * what a phone number and an address are for. Message opens a business thread
 * (`INB-1`). Review and Save go through the routes that own them. Nothing is a
 * placeholder button: a control that does nothing is worse than one that is not
 * there.
 */

import { useCallback, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { Link, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  AD_UNIT_PARAM,
  declaredAttributeKeys,
  listingAttributeSections,
  resolveBusinessActions,
  type FairPriceEstimates,
  type ListingAttributeSections,
  type VisibleAggregate,
} from '@jeiger/contracts';
import {
  Badge,
  Button,
  Card,
  GlassSurface,
  Icon,
  type IconName,
  useTheme,
} from '@jeiger/ui-native';

import { AdSlot } from '@/components/ads/AdSlot';
import { AttributeSections } from '@/components/AttributeSections';
import { CounterCodeCard } from '@/components/ads/CounterCodeCard';
import { FairPrice } from '@/components/FairPrice';
import { ProfileUpgrades } from '@/components/ProfileUpgrades';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import {
  attributeCatalogue,
  attributeKeysById,
  business,
  businessHours,
  productSearch,
  type Listing,
  type Schedule,
} from '@/lib/api/discovery';
import { listingFairPrices } from '@/lib/api/certified';
import { reviewSummary } from '@/lib/api/content';
import { createConversation } from '@/lib/api/social';
import { rememberAdHandoff, websiteFor } from '@/lib/ad-handoff';
import { certifiedWordsOf } from '@/lib/certified-copy';
import { profileUpgradesOf } from '@/lib/profile-upgrades';
import { recordAnalytics } from '@/lib/analytics';
import { shareUrlFor } from '@/lib/deep-links';
import { claimListingUrl, openOnSite } from '@/lib/for-business';
import { qaScreenPath } from '@/lib/qa-routes';
import { orderingOptions, publicMenus } from '@/lib/api/restaurant';
import { joinWaitlistPath, menuPath, reservePath } from '@/lib/restaurant-routes';
import { businessBookPath, businessQuotePath } from '@/lib/services-routes';
import { sessionState } from '@/lib/session/session-store';
import { useAnalyticsView } from '@/lib/use-analytics-view';

interface Loaded {
  readonly listing: Listing;
  readonly schedule: Schedule | null;
  readonly summary: VisibleAggregate | null;
  readonly products: readonly { id: string; name: string; priceMinor: number | null }[];
  /** Taxonomy attribute keys this listing declares — what Reserve and Join Waitlist are keyed on. */
  readonly attributeKeys: readonly string[];
  /** TASK-291: "Amenities and more" and "Services offered", by the web's rule. */
  readonly attributeSections: ListingAttributeSections;
  /** P98c: the restaurant offers an ordering link here — what Order is keyed on (q887). */
  readonly orderable: boolean;
  /** P98c: a published menu or an ordering link, so the Menu screen has something to show. */
  readonly hasMenu: boolean;
  /** TASK-106h: each Certified Partner program's ranges for the listing's region. */
  readonly fairPrices: readonly FairPriceEstimates[];
}

export default function BusinessScreen() {
  const theme = useTheme();
  const { slug, [AD_UNIT_PARAM]: unitParam } = useLocalSearchParams<{
    slug: string;
    [AD_UNIT_PARAM]?: string;
  }>();
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // P89 · `ANA-1`: one page view per visit, once the listing's id is known.
  useAnalyticsView('business.page_view', data?.listing.id);

  const read = useCallback(async (): Promise<void> => {
    if (slug === undefined) return;
    setError(null);

    try {
      const listing = await business(slug);
      // q987 · a sponsored press's unit id, for the Website button to hand on.
      rememberAdHandoff(listing.id, unitParam);

      /*
       * The listing first, then everything that needs its id — in parallel, and
       * each one allowed to fail on its own.
       *
       * A listing with no reviews yet answers the summary with "not enough to
       * display" rather than an error, but a *failed* summary read must not
       * blank the page: the name, the address and the phone number are the
       * reason somebody opened this screen.
       */
      const [schedule, summary, products, keysById, menus, options, fairPrices, catalogue] =
        await Promise.all([
          businessHours(slug).catch(() => null),
          reviewSummary('business', listing.id).catch(() => null),
          productSearch({ businessId: listing.id, limit: 6 })
            .then((page) => page.items)
            .catch(() => []),
          attributeKeysById(),
          // P98c: both answer empty — never an error — off a restaurant.
          publicMenus(listing.id),
          orderingOptions(listing.id),
          // TASK-106h · §39: never throws — a program without ranges drops out.
          listingFairPrices(listing),
          // TASK-291: never throws — a failed read draws neither section.
          attributeCatalogue(),
        ]);

      setData({
        listing,
        schedule,
        summary,
        products: products.map((product) => ({
          id: product.id,
          name: product.name,
          priceMinor: product.priceMinor,
        })),
        attributeKeys: declaredAttributeKeys(listing, keysById),
        attributeSections: listingAttributeSections(listing.attributes, catalogue),
        orderable: options.length > 0,
        hasMenu: menus.length > 0 || options.length > 0,
        fairPrices,
      });
    } catch (caught) {
      setError(describeError(caught));
    }
  }, [slug, unitParam]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  if (error !== null) {
    return (
      <Screen scroll insetBottom testID="business-screen">
        <ScreenHeader title="Listing" />
        <ErrorState message={error} onRetry={() => void read()} />
      </Screen>
    );
  }

  if (data === null) {
    return (
      <Screen testID="business-screen">
        <ScreenHeader title="Listing" />
        <Loading />
      </Screen>
    );
  }

  const { listing, schedule, summary, products } = data;
  const state = schedule?.openState?.state;

  /*
   * P94e: Reserve and Join Waitlist, decided by `resolveBusinessActions` — the
   * rule the web's action row asks — so the phone draws them exactly where the
   * web does: keyed on the `reservations` and `waitlist` taxonomy attributes
   * (q542). The restaurant's own switch is the second gate, and each screen
   * asks it (a listing without it says so rather than offering times).
   */
  const outcomes = resolveBusinessActions({
    // P98c: Order is keyed on the restaurant's ordering links, as on the web (q887).
    listing: { ordering: data.orderable },
    attributeKeys: data.attributeKeys,
    flags: {},
    features: {},
    signedIn: sessionState().tokens !== null,
  });

  const message = async (): Promise<void> => {
    try {
      /*
       * `user_business`, not `business`.
       *
       * `CreatableConversationKind` is the subset a *client* may open, and the
       * consumer-to-business thread is `user_business`; a plain `business`
       * thread is one the dashboard's inbox creates. Getting this wrong is a
       * 400 that reads like a permission problem.
       *
       * `participantIds` names the owner because the payload has to name
       * somebody, and the schema's own note is why it may not name the caller:
       * "a payload that can name its own author is a payload that can name
       * somebody else's". An unclaimed listing has no owner to message, which
       * is why the control is hidden for one.
       */
      const thread = await createConversation({
        kind: 'user_business',
        businessId: listing.id,
        participantIds: [listing.ownerUserId ?? ''],
      });
      router.push(`/messages/${thread.id}`);
    } catch (caught) {
      setNotice(describeError(caught));
    }
  };

  return (
    <Screen scroll insetBottom testID="business-screen">
      <ScreenHeader
        title={listing.name}
        {...(listing.address?.locality == null ? {} : { subtitle: listing.address.locality })}
      />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
          {state === undefined ? null : (
            <Badge tone={state === 'open' ? 'success' : 'neutral'} mono testID="open-state">
              {state}
            </Badge>
          )}
          {listing.verifiedAt === null ? null : <Badge tone="uv">Verified</Badge>}
          {/*
            TASK-106h · q1101: `certified` reads as each program's own label
            ("Certified Plumber"), the web header's rule; the generic word only
            for a response that names no program. Answered per read, so a
            suspension takes it off the next one.
          */}
          {certifiedWordsOf(listing.badges, listing.certifiedPrograms).map((word, index) => (
            <Badge key={word} tone="solid" testID={`biz-certified-${String(index)}`}>
              {word}
            </Badge>
          ))}
          {listing.venueCapable ? <Badge tone="ember">Can host events</Badge> : null}
          {/*
            The primary category only, and as a marker rather than a name:
            `BusinessCategory` is a join row — an id and `isPrimary` — and the
            label lives in the taxonomy. Rendering an id would be worse than
            rendering nothing, and resolving every id here would be a request
            per category on a screen that already makes four.
          */}
          {listing.primaryCategoryId !== null ? <Badge size="sm">Category listed</Badge> : null}
        </View>

        {listing.description === null ? null : (
          <Text style={{ ...theme.type.body, color: theme.colors.foregroundMuted }}>
            {listing.description}
          </Text>
        )}

        {/* TASK-328 · `PAGE-2`: what the listing's profile upgrades add, when it holds any. */}
        <ProfileUpgrades
          businessId={listing.id}
          businessName={listing.name}
          view={profileUpgradesOf(listing)}
        />

        <AttributeSections sections={data.attributeSections} />

        {summary === null || !summary.displayed ? null : (
          <GlassSurface>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
              <Icon name="star" size={18} color={theme.colors.brand} />
              <Text style={{ ...theme.type.price, color: theme.colors.foreground }}>
                {summary.rating === null ? '—' : summary.rating.toFixed(1)}
              </Text>
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                {`${String(summary.reviewCount)} review${summary.reviewCount === 1 ? '' : 's'}`}
              </Text>
            </View>
          </GlassSurface>
        )}

        {/*
          `REV-1`'s threshold: below it the aggregate is hidden rather than
          shown as an average of two opinions. The threshold is a `config` row,
          so this screen shows whatever an administrator decided and has no
          number of its own.
        */}
        {summary !== null && !summary.displayed ? (
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
            Not enough reviews to show a rating yet.
          </Text>
        ) : null}

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
          {listing.ownerUserId === null ? null : (
            <Action
              icon="message-circle"
              label="Message"
              onPress={() => void message()}
              testID="biz-message"
            />
          )}
          {listing.phone === null ? null : (
            <Action
              icon="send"
              label="Call"
              onPress={() => {
                recordAnalytics({ type: 'business.call_click', entityId: listing.id });
                void Linking.openURL(`tel:${listing.phone}`);
              }}
              testID="biz-call"
            />
          )}
          {listing.coordinates === null ? null : (
            <Action
              icon="map-pin"
              label="Directions"
              onPress={() => {
                recordAnalytics({ type: 'business.directions_click', entityId: listing.id });
                void Linking.openURL(
                  // The platform's own maps URL, so whichever app the user has
                  // set as their default handles it.
                  `geo:${String(listing.coordinates?.latitude)},${String(listing.coordinates?.longitude)}`,
                );
              }}
              testID="biz-directions"
            />
          )}
          {listing.website === null ? null : (
            <Action
              icon="external-link"
              label="Website"
              onPress={() => {
                recordAnalytics({ type: 'business.website_click', entityId: listing.id });
                void Linking.openURL(websiteFor(listing.id, listing.website ?? ''));
              }}
              testID="biz-website"
            />
          )}
          {outcomes.reserve === 'hide' ? null : (
            <Action
              icon="calendar-plus"
              label="Reserve"
              onPress={() => router.push(reservePath(listing.slug))}
              testID="biz-reserve"
            />
          )}
          {outcomes.join_waitlist === 'hide' ? null : (
            <Action
              icon="clock"
              label="Join Waitlist"
              onPress={() => router.push(joinWaitlistPath(listing.slug))}
              testID="biz-join-waitlist"
            />
          )}
          {/*
           * P98c: Order, from the same rule — keyed on the ordering links, no
           * account needed. It opens the Menu screen, where each link is its
           * own button and the tap records the referral.
           */}
          {outcomes.order === 'hide' ? null : (
            <Action
              icon="external-link"
              label="Order"
              onPress={() => router.push(menuPath(listing.slug))}
              testID="biz-order"
            />
          )}
          {/*
           * P94f: Request Quote and Book, from the same rule — keyed on the
           * `raq` and `appointments` taxonomy attributes (q530, q846). Whether
           * this business takes a request or books through JEIGER is each
           * screen's answer from the API, said there as a sentence.
           */}
          {outcomes.request_quote === 'hide' ? null : (
            <Action
              icon="send"
              label="Request Quote"
              onPress={() => router.push(businessQuotePath(listing.slug))}
              testID="biz-request-quote"
            />
          )}
          {outcomes.book === 'hide' ? null : (
            <Action
              icon="calendar"
              label="Book"
              onPress={() => router.push(businessBookPath(listing.slug))}
              testID="biz-book"
            />
          )}
          <Action
            icon="share-2"
            label="Share"
            onPress={() =>
              setNotice(shareUrlFor(`/biz/${listing.slug}`) ?? 'Could not build a link.')
            }
            testID="biz-share"
          />
        </View>

        {/* TASK-106h · §39: where somebody decides whether to ask for a quote. */}
        <FairPrice
          programs={data.fairPrices}
          onRequestQuote={
            outcomes.request_quote === 'hide'
              ? undefined
              : () => router.push(businessQuotePath(listing.slug))
          }
        />

        {/* q987 · TASK-101p: a sponsored visit's code to show at the till; nothing otherwise. */}
        <CounterCodeCard businessId={listing.id} />

        {notice === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
            testID="biz-notice"
          >
            {notice}
          </Text>
        )}

        {products.length === 0 ? null : (
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
              Products
            </Text>
            {products.map((product) => (
              <Card
                variant="glass"
                key={product.id}
                onPress={() => router.push(`/products/${product.id}`)}
                accessibilityLabel={product.name}
                testID={`biz-product-${product.id}`}
              >
                <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
                  {product.name}
                </Text>
              </Card>
            ))}
          </View>
        )}

        {/*
          TASK-094h · `ADS-1`'s product-feed placement. The web draws it on the
          listing's products tab (q837); the phone's products are this section,
          so it sits under it. The listing itself is the page subject, so it is
          never advertised here.
        */}
        <AdSlot
          placement="product_feed"
          pageSubjectId={listing.id}
          categoryId={listing.categoryIds[0]}
          locationId={listing.locationId ?? undefined}
        />

        {/*
          TASK-314 · `ADS-4`: a sponsored listing in the same or a related
          category (PRD §12 q1515). The server reads this listing's categories
          itself and never serves the listing its own campaign; nothing is
          drawn while the placement is closed, which is how it ships.
        */}
        <AdSlot
          placement="business_page"
          pageSubjectId={listing.id}
          locationId={listing.locationId ?? undefined}
        />

        {data.hasMenu ? (
          <Link href={menuPath(listing.slug)} asChild>
            <Button variant="secondary" fullWidth testID="biz-menu">
              Menu
            </Button>
          </Link>
        ) : null}
        <Link href={`/biz/${listing.slug}/reviews`} asChild>
          <Button variant="secondary" fullWidth testID="biz-reviews">
            Reviews
          </Button>
        </Link>
        {/* §20 — the tab exists on every listing; whether it has a section is
            the Q&A screen's to say (`business_qa` off is a sentence there). */}
        <Link href={qaScreenPath(listing.slug)} asChild>
          <Button variant="secondary" fullWidth testID="biz-qa">
            Questions & answers
          </Button>
        </Link>

        {/*
          TASK-252 (q1480): the owner's way in from their own listing, while it
          carries no `claimed` badge. The claim form takes evidence uploads and
          lives on the web, so this opens it in the browser.
        */}
        {listing.badges.includes('claimed') ? null : (
          <Text
            accessibilityRole="link"
            onPress={() => void openOnSite(claimListingUrl(listing.id))}
            style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
            testID="biz-claim"
          >
            Is this your business? <Text style={{ color: theme.colors.brand }}>Claim it</Text>
          </Text>
        )}
      </View>
    </Screen>
  );
}

/**
 * One action button. Icon plus a visible label — never icon-only.
 *
 * The design system's glass `Button` (TASK-117u2) rather than a hand-rolled
 * solid pill, so it floats like every other button; the name is the label.
 */
function Action({
  icon,
  label,
  onPress,
  testID,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  testID: string;
}) {
  const theme = useTheme();

  return (
    <Button
      variant="secondary"
      accessibilityLabel={label}
      onPress={onPress}
      iconLeft={<Icon name={icon} size={16} color={theme.colors.foregroundMuted} />}
      testID={testID}
    >
      {label}
    </Button>
  );
}
