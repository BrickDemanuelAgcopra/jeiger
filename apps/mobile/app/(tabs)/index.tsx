/**
 * The Pinterest-style product masonry — `HOME-1` through `HOME-4`, `HOME-7`.
 *
 * ## The list is virtualised, and nothing may wrap it in a ScrollView
 *
 * `MasonryFeed` is `@shopify/flash-list` with `masonry` and
 * `optimizeItemArrangement`, which recycles cells. Nesting it in a
 * `ScrollView` — which is what `<Screen scroll>` would do — disables recycling
 * and mounts every card. That is the single worst thing available on this
 * screen, so `Screen` defaults `scroll` to false and says why.
 *
 * ## The column count is configured, not chosen here
 *
 * `MasonryPage.columns` is the ladder an administrator set (`HOME-7`,
 * `/admin/feed/rules`), and `colMinPx` is the reflow mechanism: fit as many
 * columns as the width allows, at least one. So the count is computed from the
 * device's width against the *configured* minimum rather than from a breakpoint
 * this file invented — which is what makes a tablet and a phone both right, and
 * what makes changing it an admin action.
 *
 * ## Card actions are one call each, and the effect is the server's
 *
 * `POST /products/:id/actions` records the action *and* performs it: a
 * `wishlist` creates the collection entry, a `rate` creates the review. So the
 * Like button is one request, not "like, then add to a collection", and it
 * cannot half-succeed.
 *
 * `create-meetup-event` and `create-date-event` are the exception: they create
 * a **draft** (`HOME-4`, PDD §7 step 5) and navigate to the form, because what
 * carries over from the product — the venue, the theme, the currency — is the
 * server's decision.
 *
 * ## Filtered by the catalogue (TASK-250)
 *
 * Category chips above the grid (`CategoryChips`): All, then each product root
 * — Venues & Spaces and Sports & Courts first — and, under a chosen root, its
 * kinds. A choice re-reads the feed from the start with `categoryId`; a root
 * includes every kind below it. An answer for an earlier choice is dropped
 * (`ticket`), so a quick second tap never draws the first one's cards.
 *
 * ## In category sections (TASK-250b)
 *
 * With nothing chosen the screen is one section per root, and a chosen root
 * with several kinds one per kind (`categorySectionsOf`, the rule the web home
 * page asks): a heading, See all (which chooses that category), and a row of
 * its first few cards, each read with that category's filter. A chosen kind,
 * or a catalogue whose sections answer no cards, is the one feed below.
 *
 * ## Pagination is cursor-based and append-only
 *
 * `MasonryCursor` carries the day's seed, so page two is ordered consistently
 * with page one (`HOME-1`'s determinism). Re-fetching from the start on scroll
 * would re-randomise; appending is what keeps a feed stable while it grows.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PixelRatio, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import * as WebBrowser from 'expo-web-browser';
import {
  categorySectionsOf,
  handoffUnitOf,
  TRAFFIC_SOURCE_PARAM,
  type EventOccasion,
  type FeedProduct,
  type FeedSection,
  type GateOutcome,
  type MasonryCard,
  type CategoryRoot,
  type CategorySection,
  type MasonryColumnLadder,
  type ProductCardAction,
} from '@jeiger/contracts';
import { Icon, IconButton, MasonryFeed, useTheme } from '@jeiger/ui-native';

import { BrandMark, useStorefront } from '@/components/brand/Storefront';
import { CardActionsSheet } from '@/components/CardActionsSheet';
import { CategoryChips, categoryIdOf, type CategoryChoice } from '@/components/CategoryChips';
import { CategorySections, SECTION_CARDS, type CategoryShelf } from '@/components/CategorySections';
import { AnnouncementBanners } from '@/components/cms/AnnouncementBanners';
import { FeedBands } from '@/components/cms/FeedBands';
import { LegalConsent } from '@/components/cms/LegalConsent';
import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { unitParams, visitUrlFor } from '@/lib/ad-handoff';
import { reportAdClick } from '@/lib/api/ads';
import { describeError } from '@/lib/api/describe';
import { productCategories } from '@/lib/api/discovery';
import { giftCheckoutUrl } from '@/lib/api/gifts';
import {
  cardForProduct,
  FEED_DISABLED,
  cardAvailability,
  cardCreateEventReasons,
  createEventDraft,
  type CreateEventAction,
  masonryPage,
  productViewerState,
  recordProductAction,
  setProductLike,
  setProductWishlist,
  toFeedProduct,
} from '@/lib/api/feed';
import { myUserId } from '@/lib/session/me';
import { shareUrlFor } from '@/lib/deep-links';
import { columnWidthFor, columnsFor, gapFor } from '@/lib/masonry';
import { shareLink } from '@/lib/share';

interface FeedState {
  readonly cards: readonly MasonryCard[];
  /** TASK-094h: the CMS bands the page carries (`MasonryPage.sections`). */
  readonly sections: readonly FeedSection[];
  readonly ladder: MasonryColumnLadder | null;
  readonly actions: Partial<Record<ProductCardAction, GateOutcome>>;
  /** q1254: why a Create Event child is refused outright (TASK-200). */
  readonly createUnavailable: Partial<Record<CreateEventAction, string>>;
  readonly cursor: string | null;
  readonly phase: 'loading' | 'ready' | 'disabled';
}

const INITIAL: FeedState = {
  cards: [],
  sections: [],
  ladder: null,
  actions: {},
  createUnavailable: {},
  cursor: null,
  phase: 'loading',
};

/** A category section and the cards its own read answered (TASK-250b). */
interface ShelfCards {
  readonly section: CategorySection;
  readonly cards: readonly MasonryCard[];
}

/** `current` plus the ids a viewer-state page marks — a later page only adds. */
function withIds(
  current: ReadonlySet<string>,
  rows: readonly {
    readonly productId: string;
    readonly liked: boolean;
    readonly wished: boolean;
  }[],
  field: 'liked' | 'wished',
): ReadonlySet<string> {
  const ids = rows.filter((row) => row[field]).map((row) => row.productId);
  return ids.length === 0 ? current : new Set([...current, ...ids]);
}

export default function HomeScreen() {
  const theme = useTheme();
  const storefront = useStorefront();
  const { width } = useWindowDimensions();

  const [feed, setFeed] = useState<FeedState>(INITIAL);
  const [notice, setNotice] = useState<string | null>(null);
  const [sheetFor, setSheetFor] = useState<FeedProduct | null>(null);
  // The viewer's own Like and Wishlist (TASK-182, q1292), per page from
  // `viewer-state`, then by their own presses.
  const [liked, setLiked] = useState<ReadonlySet<string>>(new Set());
  const [wished, setWished] = useState<ReadonlySet<string>>(new Set());
  // TASK-250: the catalogue's roots and kinds, and the chosen one.
  const [tree, setTree] = useState<readonly CategoryRoot[]>([]);
  const [choice, setChoice] = useState<CategoryChoice | null>(null);
  /** Bumped by every fresh read; a page answering an older one is dropped. */
  const ticket = useRef(0);
  // TASK-250b: the category sections, `pending` until their reads answer; none
  // means the one feed.
  const [shelves, setShelves] = useState<readonly ShelfCards[] | 'pending'>('pending');
  const shelfTicket = useRef(0);

  /**
   * Load a page.
   *
   * The cursor is an *argument* rather than read from state, so the effect
   * below can run exactly once and the "load more" path can pass the cursor it
   * has. A `useCallback` closing over state would either go stale or re-run the
   * initial fetch on every page.
   */
  /** Add a page's `viewer-state` to what the viewer has pressed (TASK-182). */
  const adoptViewerState = useCallback(async (ids: readonly string[]): Promise<void> => {
    const state = await productViewerState(ids);
    if (state === null) return;
    setLiked((current) => withIds(current, state.items, 'liked'));
    setWished((current) => withIds(current, state.items, 'wished'));
  }, []);

  const load = useCallback(
    async (cursor?: string, categoryId?: string): Promise<void> => {
      if (cursor === undefined) ticket.current += 1;
      const mine = ticket.current;
      const page = await masonryPage({
        ...(cursor === undefined ? {} : { cursor }),
        ...(categoryId === undefined ? {} : { categoryId }),
      });
      if (mine !== ticket.current) return;

      if (page === FEED_DISABLED) {
        setFeed((previous) => ({ ...previous, phase: 'disabled' }));
        return;
      }

      // One call for the page's state; a failure draws the cards as not liked.
      void adoptViewerState(page.items.map((item) => item.productId));

      setFeed((previous) => ({
        cards: cursor === undefined ? page.items : [...previous.cards, ...page.items],
        // Every page repeats them; the latest answer is the one to draw.
        sections: page.sections,
        ladder: page.columns,
        actions: cardAvailability(page.actions),
        createUnavailable: cardCreateEventReasons(page.actions),
        cursor: page.hasMore ? page.nextCursor : null,
        phase: 'ready',
      }));
    },
    [adoptViewerState],
  );

  /**
   * Read the sections a choice is drawn in (TASK-250b): each one's first cards,
   * in parallel. A section whose read fails or answers nothing is left out; an
   * answer for an earlier choice is dropped.
   */
  const loadShelves = useCallback(
    async (roots: readonly CategoryRoot[], next: CategoryChoice | null): Promise<void> => {
      shelfTicket.current += 1;
      const mine = shelfTicket.current;
      const sections = categorySectionsOf(roots, next);
      if (sections.length === 0) {
        setShelves([]);
        return;
      }
      setShelves('pending');
      const read = await Promise.all(
        sections.map(async (section): Promise<ShelfCards | null> => {
          try {
            const page = await masonryPage({ categoryId: section.leaf.id, limit: SECTION_CARDS });
            return page === FEED_DISABLED || page.items.length === 0
              ? null
              : { section, cards: page.items };
          } catch {
            return null;
          }
        }),
      );
      if (mine !== shelfTicket.current) return;
      const kept = read.filter((shelf) => shelf !== null);
      void adoptViewerState(kept.flatMap((shelf) => shelf.cards.map((card) => card.productId)));
      setShelves(kept);
    },
    [adoptViewerState],
  );

  /*
   * `set-state-in-effect` is disabled here, and for the same reason every time
   * it appears in this app: **this is the fetch-on-mount pattern**, and the
   * rule's suggested alternatives do not apply to it. The value cannot be
   * derived during render (it comes from the network), it cannot be state's
   * initial value (there is none yet), and there is no earlier event to update
   * it from — opening the screen *is* the event.
   *
   * The rule is right about what it is actually warning against: a cascading
   * render from state that could have been computed. What would silence it
   * properly is a data-fetching library, which this app deliberately does not
   * have (`api/client.ts` explains why there is no cache here). So the rule
   * stays on for the rest of the file, and each fetch says so.
   */
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- see above
    void load();
    void productCategories().then((roots) => {
      setTree(roots);
      return loadShelves(roots, null);
    });
  }, [load, loadShelves]);

  /** A chip pressed: the feed from the start, narrowed to it (TASK-250). */
  const choose = (next: CategoryChoice | null): void => {
    setChoice(next);
    setFeed(INITIAL);
    void load(undefined, categoryIdOf(next));
    void loadShelves(tree, next);
  };
  const chips = <CategoryChips tree={tree} choice={choice} onChoose={choose} />;

  const { cards, sections, ladder, actions, createUnavailable, cursor, phase } = feed;
  const columns = ladder === null ? 2 : columnsFor(ladder, width);
  const columnWidth = columnWidthFor(ladder, width, columns);

  // Memoized so a product held by the actions sheet is the same object the feed drew.
  const products = useMemo(
    () =>
      cards.map((card) =>
        // In pixels: picked in points, a card drew the 320 px thumbnail three times too small.
        toFeedProduct(card, PixelRatio.getPixelSizeForLayoutSize(columnWidth)),
      ),
    [cards, columnWidth],
  );
  // TASK-250b: a section's card is about a third of the screen wide, so the
  // next one peeks in and says the row scrolls.
  const shelfCardWidth = Math.floor(Math.min(width * 0.42, 220));
  const shelfProducts = useMemo<readonly CategoryShelf[]>(
    () =>
      shelves === 'pending'
        ? []
        : shelves.map((shelf) => ({
            section: shelf.section,
            products: shelf.cards.map((card) =>
              toFeedProduct(card, PixelRatio.getPixelSizeForLayoutSize(shelfCardWidth)),
            ),
          })),
    [shelves, shelfCardWidth],
  );
  const drawnCards = useMemo(
    () => [...cards, ...(shelves === 'pending' ? [] : shelves.flatMap((shelf) => shelf.cards))],
    [cards, shelves],
  );
  const drawnProducts = useMemo(
    () => [...products, ...shelfProducts.flatMap((shelf) => shelf.products)],
    [products, shelfProducts],
  );

  /*
   * TASK-101o · which card a product came from, by the object the feed drew:
   * the same product can be on the feed twice (a sponsored copy on each page,
   * or organic and sponsored), and finding the first copy by id reported
   * another card's impression, or none at all for an organic first copy.
   */
  const cardOf = (product: FeedProduct): MasonryCard | undefined =>
    cardForProduct(drawnCards, drawnProducts, product);

  /**
   * An `upgrade` Like, Wishlist or Rate is answered before the API is called
   * (TASK-182): signed out it goes to sign-in and back; signed in it says the
   * plan does not include it, rather than a request that is bound to fail.
   */
  const needsSignIn = async (action: 'like' | 'wishlist' | 'rate'): Promise<boolean> => {
    if (actions[action] !== 'upgrade') return false;
    if ((await myUserId()) === null) {
      router.push({ pathname: '/(auth)/login', params: { next: '/' } });
    } else {
      setNotice('That needs a different plan.');
    }
    return true;
  };

  /**
   * Like and Wishlist are toggles (q1292): optimistic, `PUT` on and `DELETE`
   * off, reverted on failure, with a selection tick (`expo-haptics`, which
   * follows the phone's own haptics setting).
   */
  const toggle = async (kind: 'like' | 'wishlist', productId: string): Promise<void> => {
    if (await needsSignIn(kind)) return;
    const set = kind === 'like' ? setLiked : setWished;
    const on = !(kind === 'like' ? liked : wished).has(productId);
    const flip = (current: ReadonlySet<string>, add: boolean) => {
      const next = new Set(current);
      if (add) next.add(productId);
      else next.delete(productId);
      return next;
    };
    set((current) => flip(current, on));
    void Haptics.selectionAsync().catch(() => undefined);
    try {
      if (kind === 'like') {
        await setProductLike(productId, on);
        setNotice(on ? 'Liked.' : 'Like removed.');
      } else {
        await setProductWishlist(productId, on);
        setNotice(on ? 'Saved to your wishlist.' : 'Removed from your wishlist.');
      }
    } catch (caught) {
      set((current) => flip(current, !on));
      throw caught;
    }
  };

  /**
   * TASK-251b (PRD §12 q1479): Host a Party / Get a Friendly Game Going — the
   * card's Meetup draft, then the occasion's own screen. Signed out, sign in
   * first; out of allowance, say so, as Create Meetup Event does.
   */
  const startOccasion = async (occasion: EventOccasion, product: FeedProduct): Promise<void> => {
    setSheetFor(null);
    try {
      if (actions['create-meetup-event'] === 'upgrade') {
        if ((await myUserId()) === null) {
          router.push({ pathname: '/(auth)/login', params: { next: '/' } });
        } else {
          setNotice('That needs a different plan.');
        }
        return;
      }
      const draft = await createEventDraft({ fromProductId: product.id, type: 'meetup' });
      router.push({ pathname: '/events/occasion', params: { draftId: draft.id, occasion } });
    } catch (caught) {
      setNotice(describeError(caught));
    }
  };

  const act = async (action: ProductCardAction, product: FeedProduct): Promise<void> => {
    setSheetFor(null);
    const card = cardOf(product);

    try {
      switch (action) {
        case 'open':
        case 'rate':
          // Both open the product screen; Rate opens its rating sheet at once
          // (`?rate=1`, TASK-182) rather than landing on a screen with none.
          // An `upgrade` Rate signs in first, as Like and Wishlist do.
          // `?via=feed` is §34's traffic source (P89); a sponsored card's is
          // `ad`, and its open is the advertiser's click (TASK-094h, the web's
          // q840) — reported, never waited on.
          if (action === 'open' && card?.sponsored === true) reportAdClick(card.ad?.impressionId);
          if (action === 'rate' && (await needsSignIn('rate'))) return;
          router.push({
            pathname: '/products/[productId]',
            params: {
              productId: product.id,
              ...(action === 'rate' ? { rate: '1' } : {}),
              [TRAFFIC_SOURCE_PARAM]: card?.sponsored === true ? 'ad' : 'feed',
              // q987 · an organization's card carries its unit's id on.
              ...unitParams(handoffUnitOf(card?.ad)),
            },
          });
          return;

        case 'visit': {
          // Recorded rather than merely opened: `POST .../actions` counts the
          // visit and answers with the *moderated* URL, so this screen never
          // becomes an open redirector.
          // TASK-101p (q987) · a sponsored card's Visit is the advertiser's
          // click too, and an organization's unit hands its id to the site.
          if (card?.sponsored === true) reportAdClick(card.ad?.impressionId);
          await recordProductAction(product.id, { type: 'visit' });
          const target = card === undefined ? null : visitUrlFor(card);
          if (target === null) setNotice('This business has not listed a website.');
          else await WebBrowser.openBrowserAsync(target);
          return;
        }

        case 'share': {
          // The share URL travels on the card because the origins are `config`
          // rows a white-label brand overrides (`MON-4`); the local fallback is
          // for a card that predates the field.
          const url = card?.share.url ?? shareUrlFor(`/products/${product.id}`);
          if (url === null) {
            setNotice('That link could not be built.');
            return;
          }
          if (await shareLink(url, product.name)) {
            await recordProductAction(product.id, { type: 'share' });
          }
          return;
        }

        case 'like':
        case 'wishlist':
          await toggle(action, product.id);
          return;

        case 'gift':
          // P76 · `HOME-5`: the web checkout, in the system browser — the
          // phone takes no card itself until P78's native billing (q474).
          await WebBrowser.openBrowserAsync(giftCheckoutUrl(product.id));
          return;

        case 'create-date-event':
          // PRD §12 q450: who the date is with is asked before the draft exists.
          router.push({ pathname: '/events/date-with', params: { productId: product.id } });
          return;

        case 'create-meetup-event': {
          const draft = await createEventDraft({ fromProductId: product.id, type: 'meetup' });
          router.push({ pathname: '/events/new', params: { draftId: draft.id } });
          return;
        }
      }
    } catch (caught) {
      setNotice(describeError(caught));
    }
  };

  const header = (
    <ScreenHeader
      title={storefront.name}
      leading={<BrandMark />}
      subtitle="Products near you"
      right={
        <IconButton
          label="Refresh the feed"
          variant="ghost"
          onPress={() => {
            setFeed(INITIAL);
            void load(undefined, categoryIdOf(choice));
            void loadShelves(tree, choice);
          }}
          testID="feed-refresh"
        >
          <Icon name="repeat" color={theme.colors.foregroundMuted} />
        </IconButton>
      }
    />
  );

  /*
   * TASK-094h · `CMS-1`: the announcements live for this viewer and the
   * consent prompt, above whatever the feed does — both read on focus and draw
   * nothing when there is nothing to say (or it cannot be read).
   */
  const noticesInset = (inset: number) => (
    <View style={{ paddingHorizontal: inset, gap: theme.space[3], paddingBottom: theme.space[3] }}>
      <LegalConsent />
      <AnnouncementBanners />
    </View>
  );
  const notices = noticesInset(theme.space[4]);

  if (phase === 'loading' || (phase === 'ready' && shelves === 'pending')) {
    return (
      <Screen testID="home-screen">
        {header}
        {chips}
        <Loading testID="feed-loading" />
      </Screen>
    );
  }

  /*
   * The feed is off for this caller.
   *
   * `masonry_home_v2` ships off like every flag, and `GET /feed/masonry`
   * answers 403 with reason `flag`. Its own Swagger says to "render the v1 home
   * page rather than an error", and this is that: search is the pre-masonry way
   * to find something.
   */
  if (phase === 'disabled') {
    return (
      <Screen testID="home-screen">
        {header}
        {notices}
        <ErrorState
          message="The product feed is not switched on for your area yet. Search still works."
          onRetry={() => {
            setFeed(INITIAL);
            void load();
          }}
          testID="home-disabled"
        />
      </Screen>
    );
  }

  return (
    <Screen testID="home-screen">
      {header}
      {chips}

      {notice === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{
            ...theme.type.bodySm,
            color: theme.colors.foregroundMuted,
            paddingHorizontal: theme.space[4],
            paddingBottom: theme.space[2],
          }}
          testID="home-notice"
        >
          {notice}
        </Text>
      )}

      {shelves !== 'pending' && shelves.length > 0 ? (
        <CategorySections
          shelves={shelfProducts}
          cardWidth={shelfCardWidth}
          header={
            <View style={{ paddingHorizontal: theme.space[4] }}>
              {noticesInset(0)}
              <FeedBands sections={sections} />
            </View>
          }
          onSeeAll={(section) => choose({ root: section.root, child: section.child })}
          onAction={(action, product) => void act(action, product)}
          onMore={setSheetFor}
          keyOf={(product) => cardOf(product)?.ad?.impressionId ?? product.id}
        />
      ) : products.length === 0 ? (
        // Empty is not an error: an area with no products yet should say so and
        // offer the way forward, not a retry for something that did not fail.
        <ScrollView>
          {notices}
          <View style={{ paddingHorizontal: theme.space[4] }}>
            <FeedBands sections={sections} />
          </View>
          <EmptyState
            icon="package"
            title="Nothing here yet"
            message={
              choice === null
                ? 'Businesses near you have not listed products yet.'
                : `Nothing in ${choice.child?.name ?? choice.root.name} yet. New places are added all the time.`
            }
            testID="feed-empty"
          />
        </ScrollView>
      ) : (
        <MasonryFeed
          products={products}
          columns={columns}
          gap={gapFor(ladder, width)}
          padding={theme.space[2]}
          onAction={(action, product) => void act(action, product)}
          onMore={setSheetFor}
          // A sponsored copy of a product is its own cell, keyed by its impression.
          keyOf={(product) => cardOf(product)?.ad?.impressionId ?? product.id}
          // Position-0 bands above the grid, as on the web (q735).
          header={
            // The list already pads its content, so the header adds none.
            <View>
              {noticesInset(0)}
              <FeedBands sections={sections} />
            </View>
          }
          onEndReached={() => {
            if (cursor !== null) void load(cursor, categoryIdOf(choice));
          }}
          testID="masonry-feed"
        />
      )}

      <CardActionsSheet
        product={sheetFor}
        availability={actions}
        createUnavailable={createUnavailable}
        liked={sheetFor !== null && liked.has(sheetFor.id)}
        wished={sheetFor !== null && wished.has(sheetFor.id)}
        onAction={(action, product) => void act(action, product)}
        onOccasion={(occasion, product) => void startOccasion(occasion, product)}
        onClose={() => setSheetFor(null)}
      />
    </Screen>
  );
}
