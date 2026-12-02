'use client';

/**
 * The Pinterest-style product masonry (`HOME-1`, `HOME-2`, `HOME-3`, `HOME-4`,
 * `HOME-7`; PDD §7; feature map §6).
 *
 * ## What is a client component, and what is not
 *
 * The first page is **server-rendered** and arrives as a prop: a home feed
 * whose first paint waits on a browser fetch is a blank page for a round trip,
 * and it is the page a crawler sees. What needs the browser is only what comes
 * after — the cursor, the intersection observer, the optimistic like state and
 * the two dialogs.
 *
 * ## The columns come from an administrator, not from this file
 *
 * `HOME-7` puts "breakpoints" under Super Admin and `MasonryPage.columns`
 * carries the ladder on every page. It is passed straight to `MasonryGrid`,
 * which lands it on the element as custom properties — so changing the layout
 * is a config write rather than a deployment. Writing `lg:columns-4` here would
 * be exactly the thing that requirement forbids.
 *
 * `colMinPx` is the default mechanism and the ladder is the override; both are
 * served precisely so this component does not have to know which one the
 * operator chose.
 *
 * ## Which actions exist is decided once, per page, by the server
 *
 * `MasonryPage.actions` is a `can()` decision per action for *this caller*,
 * resolved once rather than per card — "every gate is a property of the caller,
 * not of the product". It is turned into `GateOutcome`s by `cardAvailability`
 * and handed to every card, so a hidden action cannot be clicked and an
 * upgrade-gated one is marked rather than silently broken.
 *
 * This is an affordance, not the enforcement. The enforcement is `@Requires` on
 * the API, which runs the same resolver — a forged click reaches a 403.
 *
 * ## Optimistic state is local and narrow
 *
 * Like and Wishlist flip immediately and revert on failure. There is no
 * per-viewer "have I liked this" on the wire — `ProductStats` carries counts
 * and nothing else — so the initial state of every card is "not liked", and
 * that is honest rather than wrong: it reflects this session. Recorded in
 * PRD §12.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  Button,
  MasonryGrid,
  ProductCard,
  Skeleton,
  type CreateEventAction,
  type ProductCardAction,
  type ProductCardAvailability,
} from '@jeiger/ui';
import {
  adCardPromotionOf,
  handoffUnitOf,
  trackingPhoneHref,
  unpayableBusinessIds,
  websiteWithAdUnit,
  withAdUnit,
  withTrafficSource,
  DEFAULT_RATING_SCALE_MAX,
  type EventOccasion,
  type FeedProduct,
  type HiddenReason,
  type MasonryCard,
  type MasonryColumnLadder,
  type ProductViewerStatePage,
} from '@jeiger/contracts';

import { reportAdClick } from '@/lib/client/ad-click';
import { createEventReasons, createSignInHref, occasionSignInHref } from '@/lib/create-event-view';
import { CSRF_FIELD } from '@/lib/csrf-field';
import {
  createEventDraft,
  dateInvitees,
  recordProductAction,
  setProductToggle,
} from '@/actions/product.actions';
import { DateInviteeDialog, type DateInviteeChoice } from '@/components/feed/date-invitee-dialog';
import { FeedStatus } from '@/components/feed/feed-status';
import { RateDialog } from '@/components/feed/rate-dialog';
import { ShareDialog, type ShareTarget } from '@/components/feed/share-dialog';

export interface MasonryFeedProps {
  readonly csrf: string;
  readonly signedIn: boolean;
  readonly initialItems: readonly MasonryCard[];
  readonly initialCursor: string | null;
  readonly initialHasMore: boolean;
  readonly columns: MasonryColumnLadder;
  readonly availability: ProductCardAvailability;
  /**
   * The `upgrade` actions refused only because an allowance is spent, with when
   * it comes back (`cardQuotaResets`). Pressing one says so instead of
   * `upgradeToCreate`'s "your plan doesn't include this" (TASK-130b).
   */
  readonly quotaResets?: Partial<Record<ProductCardAction, string | null>>;
  /** Narrows the feed, from a category chip. Echoed on every page request. */
  readonly categoryId?: string | undefined;
  /**
   * TASK-193 (PRD §12 q1302): the first page's businesses that cannot be paid
   * for a gift (`unpayableBusinessIds`). Their cards draw Gift this disabled
   * with a sentence; every later page adds its own answer.
   */
  readonly initialUnpayable?: readonly string[];
  /**
   * TASK-200 (PRD §12 q1254): the Create Event children `can()` refused this
   * signed-in caller for a reason no upgrade reaches (`cardCreateEventDenials`).
   * Every card draws them disabled with a sentence rather than dropping them.
   */
  readonly createDenials?: Partial<Record<CreateEventAction, HiddenReason>>;
  /**
   * The signed-in viewer's own like, Wishlist and rating for the first page,
   * read on the server in one `viewer-state` call (TASK-182, q1292); `null`
   * signed out or when it could not be read. Later pages bring their own.
   */
  readonly initialViewer?: ProductViewerStatePage | null;
  /**
   * TASK-250b: the grid's accessible name, when the page draws several grids
   * (one per category) and each must be told apart. Defaults to the feed's.
   */
  readonly gridLabel?: string | undefined;
  /**
   * TASK-250b: a category section's few cards, not a feed — no "that's
   * everything" line under it (its heading's "See all" leads to the rest).
   */
  readonly bounded?: boolean | undefined;
}

/** The ids a viewer-state page says are liked, wished, and rated. */
function viewerSets(page: ProductViewerStatePage | null | undefined): {
  liked: Set<string>;
  wished: Set<string>;
  ratings: Map<string, number>;
} {
  const liked = new Set<string>();
  const wished = new Set<string>();
  const ratings = new Map<string, number>();
  for (const row of page?.items ?? []) {
    if (row.liked) liked.add(row.productId);
    if (row.wished) wished.add(row.productId);
    if (row.myRating !== null) ratings.set(row.productId, row.myRating);
  }
  return { liked, wished, ratings };
}

/** `current` plus every asked id the page says is set — a later page only adds. */
function withAsked(
  current: ReadonlySet<string>,
  fresh: ReadonlySet<string>,
  asked: readonly string[],
): ReadonlySet<string> {
  const next = new Set(current);
  for (const id of asked) if (fresh.has(id)) next.add(id);
  return next;
}

/** No action refused for a spent allowance: one object, so the default is stable. */
const NO_QUOTA_RESETS: Partial<Record<ProductCardAction, string | null>> = {};
/** No business known to be unpayable: one array, so the default is stable. */
const NO_BUSINESSES: readonly string[] = [];
/** No Create Event child refused: one object, so the default is stable. */
const NO_DENIALS: Partial<Record<CreateEventAction, HiddenReason>> = {};

/** How many skeleton tiles stand in for a page being fetched. */
const SKELETON_COUNT = 8;

/**
 * How far ahead of the last card the next page starts loading.
 *
 * Generous on purpose: a feed that waits until the sentinel is *visible* shows
 * a spinner on every scroll, and the request is cheap next to that.
 */
const PREFETCH_MARGIN = '800px';

export function MasonryFeed({
  csrf,
  signedIn,
  initialItems,
  initialCursor,
  initialHasMore,
  columns,
  availability,
  quotaResets = NO_QUOTA_RESETS,
  categoryId,
  initialUnpayable = NO_BUSINESSES,
  createDenials = NO_DENIALS,
  initialViewer = null,
  gridLabel,
  bounded = false,
}: MasonryFeedProps): React.JSX.Element {
  const t = useTranslations('feed');
  const tAds = useTranslations('ads.slot');
  const router = useRouter();

  const [items, setItems] = useState<readonly MasonryCard[]>(initialItems);
  const [cursor, setCursor] = useState<string | null>(initialCursor);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<{ text: string; tone: 'info' | 'error' }>({
    text: '',
    tone: 'info',
  });

  const [unpayable, setUnpayable] = useState<ReadonlySet<string>>(() => new Set(initialUnpayable));
  const [liked, setLiked] = useState<ReadonlySet<string>>(() => viewerSets(initialViewer).liked);
  const [wishlisted, setWishlisted] = useState<ReadonlySet<string>>(
    () => viewerSets(initialViewer).wished,
  );
  /** The viewer's own ratings, so Rate opens on the stars they gave (q1292). */
  const [ratings, setRatings] = useState<ReadonlyMap<string, number>>(
    () => viewerSets(initialViewer).ratings,
  );
  const [ratingScaleMax, setRatingScaleMax] = useState(
    initialViewer?.ratingScaleMax ?? DEFAULT_RATING_SCALE_MAX,
  );

  const [rating, setRating] = useState<{ id: string; name: string } | null>(null);
  const [sharing, setSharing] = useState<ShareTarget | null>(null);
  const [choosing, setChoosing] = useState<DateInviteeChoice | null>(null);
  const [drafting, startTransition] = useTransition();

  const sentinel = useRef<HTMLDivElement>(null);
  /*
   * The request in flight, so the observer firing twice — which it does, on a
   * fast scroll — cannot fetch the same cursor twice and append it twice.
   * A ref rather than the `loading` state: state updates are batched and the
   * second call would read the old value.
   */
  const inFlight = useRef(false);

  const loadMore = useCallback(async (): Promise<void> => {
    if (inFlight.current || !hasMore || cursor === null) return;

    inFlight.current = true;
    setLoading(true);

    try {
      const params = new URLSearchParams({ cursor });
      if (categoryId !== undefined) params.set('categoryId', categoryId);

      const response = await fetch(`/api/feed/masonry?${params.toString()}`, {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error('feed');

      const page = (await response.json()) as {
        items?: MasonryCard[];
        nextCursor?: string | null;
        hasMore?: boolean;
        payableBusinessIds?: string[];
        viewer?: ProductViewerStatePage | null;
      };

      // The page's own viewer state, read by the route with this session. A
      // press made while the page was in flight wins over what it says.
      if (page.viewer !== undefined && page.viewer !== null) {
        const fresh = viewerSets(page.viewer);
        const asked = page.viewer.items.map((row) => row.productId);
        setLiked((current) => withAsked(current, fresh.liked, asked));
        setWishlisted((current) => withAsked(current, fresh.wished, asked));
        setRatings((current) => new Map([...fresh.ratings, ...current]));
        setRatingScaleMax(page.viewer.ratingScaleMax);
      }

      setItems((current) => [...current, ...(page.items ?? [])]);
      // q1302: a page that answered says, for each of its businesses, whether
      // it can be paid; one that did not leaves what earlier pages said.
      if (page.payableBusinessIds !== undefined) {
        const payable = new Set(page.payableBusinessIds);
        const answered = unpayableBusinessIds({
          items: page.items ?? [],
          payableBusinessIds: page.payableBusinessIds,
        });
        setUnpayable((current) => {
          const next = new Set([...current].filter((id) => !payable.has(id)));
          for (const id of answered) next.add(id);
          return next;
        });
      }
      setCursor(page.nextCursor ?? null);
      setHasMore(page.hasMore === true && (page.nextCursor ?? null) !== null);
    } catch {
      // The feed keeps what it has and offers a retry. An infinite scroller
      // that replaces the page with an error has thrown away everything the
      // reader had already scrolled past.
      setHasMore(false);
      setStatus({ text: t('loadFailed'), tone: 'error' });
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, [categoryId, cursor, hasMore, t]);

  useEffect(() => {
    const node = sentinel.current;
    if (node === null || !hasMore) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore();
      },
      { rootMargin: PREFETCH_MARGIN },
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loadMore]);

  /** One card action, recorded through the Server Action. */
  const record = useCallback(
    (productId: string, type: string, onDone?: (url?: string) => void): void => {
      const form = new FormData();
      form.set(CSRF_FIELD, csrf);
      form.set('productId', productId);
      form.set('type', type);

      startTransition(async () => {
        const outcome = await recordProductAction(undefined, form);
        if (outcome.ok) {
          onDone?.(outcome.data.url);
          return;
        }
        // TASK-101p · an action that goes on (Visit) goes on without its counter:
        // a visitor has no session to record with, and a dead counter never costs
        // the click — the card's own URL stands in for the moderated one.
        if (onDone !== undefined) {
          onDone(undefined);
          return;
        }
        setStatus({
          text: outcome.code === 'rate_limited' ? t('likeLimitReached') : outcome.message,
          tone: 'error',
        });
      });
    },
    [csrf, t],
  );

  const toggle = useCallback(
    (
      productId: string,
      type: 'like' | 'wishlist',
      set: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>,
    ): void => {
      const willAdd = !(type === 'like' ? liked : wishlisted).has(productId);

      // Optimistic, then reverted on failure. A feed where a like takes a round
      // trip to appear feels broken. The API is idempotent (q1292), so a second
      // press while the first is in flight lands on the state it shows.
      set((current) => {
        const next = new Set(current);
        if (willAdd) next.add(productId);
        else next.delete(productId);
        return next;
      });

      const form = new FormData();
      form.set(CSRF_FIELD, csrf);
      form.set('productId', productId);
      form.set('kind', type);
      form.set('on', String(willAdd));

      startTransition(async () => {
        const outcome = await setProductToggle(undefined, form);
        if (outcome.ok) {
          const text =
            type === 'like'
              ? willAdd
                ? t('liked')
                : t('unliked')
              : willAdd
                ? t('wishlisted')
                : t('unwishlisted');
          setStatus({ text, tone: 'info' });
          return;
        }

        set((current) => {
          const next = new Set(current);
          if (willAdd) next.delete(productId);
          else next.add(productId);
          return next;
        });
        setStatus({
          text: outcome.code === 'rate_limited' ? t('likeLimitReached') : outcome.message,
          tone: 'error',
        });
      });
    },
    [csrf, liked, t, wishlisted],
  );

  /** `HOME-4` — the pre-filled draft, then the form. */
  const startEvent = useCallback(
    (
      productId: string,
      type: 'meetup' | 'date',
      matchId?: string,
      occasion?: EventOccasion,
    ): void => {
      const form = new FormData();
      form.set(CSRF_FIELD, csrf);
      form.set('productId', productId);
      form.set('type', type);
      if (matchId !== undefined) form.set('matchId', matchId);

      startTransition(async () => {
        const outcome = await createEventDraft(undefined, form);
        if (outcome.ok) {
          setChoosing(null);
          // TASK-251: a party or a game opens its own form on the same page.
          router.push(
            occasion === undefined
              ? `/events/new?draft=${outcome.data.id}`
              : `/events/new?draft=${outcome.data.id}&occasion=${occasion}`,
          );
          return;
        }
        setChoosing(null);
        setStatus({
          text: outcome.code === 'plan' ? t('upgradeToCreate') : outcome.message,
          tone: 'error',
        });
      });
    },
    [csrf, router, t],
  );

  /**
   * PRD §12 q450 — a Date Event from a card asks who it is with, from the
   * viewer's active matches; with none to offer it opens the draft as before.
   */
  const startDate = useCallback(
    (productId: string, productName: string): void => {
      startTransition(async () => {
        const invitees = await dateInvitees();
        if (invitees.length === 0) {
          startEvent(productId, 'date');
          return;
        }
        setChoosing({ productId, productName, invitees });
      });
    },
    [startEvent],
  );

  /** q1254: each refused Create Event child's sentence, the same on every card. */
  const createUnavailable = useMemo(
    () => createEventReasons(createDenials, (key) => t(`createUnavailable.${key}`)),
    [createDenials, t],
  );

  /** `MasonryCard` → the presentational shape `packages/ui` renders. */
  const cards = useMemo(
    () =>
      items.map((card) => ({
        card,
        product: toFeedProduct(card, (name) => tAds('coBrand', { name })),
      })),
    [items, tAds],
  );

  const onAction = useCallback(
    (action: ProductCardAction, product: FeedProduct): void => {
      /*
       * TASK-101o · the card that was pressed, by the object the grid drew —
       * never by product id. The same product can be on the page twice (a
       * sponsored card on every page the scroller loads, or organic on one page
       * and sponsored on another), and finding the first copy by id reported
       * another card's impression, or none at all for an organic first copy.
       */
      const card =
        cards.find((entry) => entry.product === product)?.card ??
        items.find((item) => item.productId === product.id);
      if (card === undefined) return;

      // An action the caller marked `upgrade` is rendered but must not be
      // *performed*: the API would refuse it, and a 403 rendered as a generic
      // error tells the person nothing about what to do. The prompt does.
      if (availability[action] === 'upgrade') {
        // Signed out, `upgrade` means "an account" (`SIGNED_OUT_AVAILABILITY`):
        // sign in and come back to this page — or, for a Create Event child,
        // to that product's create flow (q1254, `createResumeHref`).
        if (!signedIn) {
          if (action === 'create-meetup-event' || action === 'create-date-event') {
            router.push(
              createSignInHref(card.productId, action) as Parameters<typeof router.push>[0],
            );
            return;
          }
          const here = `${globalThis.location.pathname}${globalThis.location.search}`;
          router.push(`/login?next=${encodeURIComponent(here)}`);
          return;
        }
        const resetsAt = quotaResets[action];
        setStatus({
          text:
            resetsAt === undefined
              ? t('upgradeToCreate')
              : resetsAt === null
                ? t('quotaUsed')
                : t('quotaUsedUntil', { at: new Date(resetsAt) }),
          tone: 'error',
        });
        return;
      }

      switch (action) {
        case 'open':
          // The card's title is an anchor; the click is already navigating.
          // Recorded nowhere as a product action (`PRODUCT_ACTION_TYPES` has no
          // `open`), but a sponsored card's click is the advertiser's
          // (TASK-094a · `ADS-1`), reported as a beacon that never waits.
          if (card.sponsored) reportAdClick(card.ad?.impressionId);
          break;
        case 'share':
          setSharing({
            productId: card.productId,
            name: card.name,
            url: card.share.url,
            appUrl: card.share.appUrl,
          });
          break;
        case 'visit':
          /*
           * The API answers with the moderated URL rather than redirecting,
           * "so the client chooses how to open it and this endpoint never
           * becomes an open redirector". A new tab with `noopener` is that
           * choice; `card.visitUrl` is the same value and is used when the
           * counter write fails, so a dead counter never costs a click.
           *
           * TASK-101p (q987) · a sponsored card's Visit is the advertiser's
           * click as much as its open (the beacon counts one per impression),
           * and an organization's unit hands its id to the site it opens, the
           * listing's Website link's way, so the brand can report it.
           */
          if (card.sponsored) reportAdClick(card.ad?.impressionId);
          record(card.productId, 'visit', (url) => {
            const target = url ?? card.visitUrl;
            if (target !== null && target !== undefined) {
              globalThis.open(
                websiteWithAdUnit(target, handoffUnitOf(card.ad)),
                '_blank',
                'noopener,noreferrer',
              );
            }
          });
          break;
        case 'like':
          toggle(card.productId, 'like', setLiked);
          break;
        case 'wishlist':
          toggle(card.productId, 'wishlist', setWishlisted);
          break;
        case 'rate':
          setRating({ id: card.productId, name: card.name });
          break;
        case 'gift':
          // P76 · `HOME-5`: the checkout is a page, not a dialog — the phone
          // opens the same page, and a card form inside a masonry grid would be
          // one more place Stripe's iframe has to survive a re-render.
          router.push(`/gifts/new?productId=${encodeURIComponent(card.productId)}`);
          break;
        case 'create-meetup-event':
          startEvent(card.productId, 'meetup');
          break;
        case 'create-date-event':
          startDate(card.productId, card.name);
          break;
      }
    },
    [
      availability,
      cards,
      items,
      quotaResets,
      record,
      router,
      signedIn,
      startDate,
      startEvent,
      t,
      toggle,
    ],
  );

  /**
   * TASK-251 (PRD §12 q1479): Host a Party / Get a Friendly Game Going. Both
   * are a Meetup, so they answer to Create Meetup Event's gate: signed out,
   * sign in and come back; out of allowance, say so; otherwise the card's
   * draft, then the occasion's own form.
   */
  const onOccasion = useCallback(
    (occasion: EventOccasion, product: FeedProduct): void => {
      const card =
        cards.find((entry) => entry.product === product)?.card ??
        items.find((item) => item.productId === product.id);
      if (card === undefined) return;
      if (availability['create-meetup-event'] === 'upgrade') {
        if (!signedIn) {
          // TASK-251b: back to that product, one press from the occasion's form.
          router.push(
            occasionSignInHref(card.productId, occasion) as Parameters<typeof router.push>[0],
          );
          return;
        }
        const resetsAt = quotaResets['create-meetup-event'];
        setStatus({
          text:
            resetsAt === undefined
              ? t('upgradeToCreate')
              : resetsAt === null
                ? t('quotaUsed')
                : t('quotaUsedUntil', { at: new Date(resetsAt) }),
          tone: 'error',
        });
        return;
      }
      startEvent(card.productId, 'meetup', undefined, occasion);
    },
    [availability, cards, items, quotaResets, router, signedIn, startEvent, t],
  );

  const occasionLabels = useMemo(
    () => ({ party: t('occasion.party'), game: t('occasion.game') }),
    [t],
  );

  return (
    <div className="flex flex-col gap-4">
      <FeedStatus message={status.text} tone={status.tone} />

      <MasonryGrid
        columns={columns}
        colMin={`${columns.colMinPx}px`}
        gap={`${columns.gapPx}px`}
        aria-label={gridLabel ?? t('gridLabel')}
      >
        {cards.map(({ card, product }) => (
          <ProductCard
            // A sponsored copy of a product is its own card (TASK-101o): keyed by its impression.
            key={card.ad?.impressionId ?? card.productId}
            product={product}
            // `HOME-8` (TASK-132): the product's own page. `?via=feed` is §34's
            // traffic source (P89); an organization's sponsored card also
            // carries its unit's id (`?jeiger_unit=`, q987), which the page's
            // link to the listing hands on.
            href={withAdUnit(
              withTrafficSource(`/products/${encodeURIComponent(card.productId)}`, 'feed'),
              handoffUnitOf(card.ad),
            )}
            linkComponent={Link}
            available={availability}
            // Signed out, an `upgrade` entry goes to sign-in when pressed, so it
            // carries no mark (owner, TASK-144).
            upgradeLabel={signedIn ? t('upgradeLabel') : null}
            {...(unpayable.has(card.businessId) ? { giftUnavailable: t('giftUnavailable') } : {})}
            createEventUnavailable={createUnavailable}
            onOccasion={onOccasion}
            occasionLabels={occasionLabels}
            liked={liked.has(card.productId)}
            wishlisted={wishlisted.has(card.productId)}
            onAction={onAction}
            headingLevel={3}
          />
        ))}

        {loading
          ? Array.from({ length: SKELETON_COUNT }, (_, index) => (
              // `aria-hidden`, because a placeholder is not content: a screen
              // reader hears the live region say "loading" instead.
              <Skeleton
                key={`skeleton-${index}`}
                aria-hidden="true"
                className="jg-masonry-item mb-(--masonry-gap) h-64 w-full rounded-card"
              />
            ))
          : null}
      </MasonryGrid>

      {hasMore ? (
        <>
          <div ref={sentinel} aria-hidden="true" className="h-px w-full" />
          {/*
            The manual control is not a fallback for a broken observer — it is
            the control for anybody whose browser or settings make an
            intersection-driven feed unusable, and for a keyboard user who never
            scrolls the sentinel into view at all (WCAG 2.1.1).
          */}
          <Button
            type="button"
            variant="secondary"
            className="self-center"
            loading={loading}
            onClick={() => void loadMore()}
          >
            {loading ? t('loading') : t('loadMore')}
          </Button>
        </>
      ) : items.length > 0 && !bounded ? (
        <p className="self-center text-sm text-foreground-muted">{t('endOfFeed')}</p>
      ) : null}

      {/*
        Sharing needs no account, so the sheet is mounted for everybody — it is
        one of the three things `feed.ts`'s `SIGNED_OUT_AVAILABILITY` leaves
        open, and the reason a logged-out home feed is worth having.

        Rating does need one, and the dialog is not mounted without a session:
        signed out, Rate is shown but leads to sign-in (TASK-117n), so the
        dialog is never asked for.
      */}
      <ShareDialog
        csrf={csrf}
        target={sharing}
        onOpenChange={(open) => {
          if (!open) setSharing(null);
        }}
      />

      {signedIn ? (
        <DateInviteeDialog
          choice={choosing}
          pending={drafting}
          onChoose={(productId, matchId) => startEvent(productId, 'date', matchId)}
          onOpenChange={(open) => {
            if (!open) setChoosing(null);
          }}
        />
      ) : null}

      {signedIn ? (
        <RateDialog
          csrf={csrf}
          product={rating}
          scaleMax={ratingScaleMax}
          initialRating={rating === null ? null : (ratings.get(rating.id) ?? null)}
          onOpenChange={(open) => {
            if (!open) setRating(null);
          }}
          onRated={(productId, value) => {
            setRatings((current) => new Map(current).set(productId, value));
            setStatus({ text: t('rated'), tone: 'info' });
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * The wire card → the presentational one.
 *
 * Two shapes on purpose, and `MasonryCardSchema`'s header says why: the wire
 * card carries the ids an action posts to and the slugs a link is built from,
 * while `FeedProduct` is "the smaller presentational shape" three surfaces
 * render. The conversion is here, once.
 *
 * `priceMinor` is the one field that does not map cleanly: the wire allows
 * `null` for a product with no price, and `FeedProduct` does not. `0` is the
 * honest rendering — `formatMoney` gives "£0.00", which is what a product with
 * no price set looks like until somebody sets one — and it keeps every amount
 * an integer in minor units, which is the rule that matters.
 *
 * The widest variant is chosen for `imageUrl`: the ladder is ascending by
 * width, and a masonry tile is the largest thing on the page on a phone.
 */
function toFeedProduct(card: MasonryCard, coBrandLabel: (partner: string) => string): FeedProduct {
  // q996 · an enterprise unit's creative, under the product it promotes.
  const promotion = adCardPromotionOf(card.ad?.creative);
  const widest = card.image.variants[card.image.variants.length - 1];

  return {
    id: card.productId,
    name: card.name,
    business: card.businessName,
    priceMinor: card.priceMinor ?? 0,
    currency: card.currency,
    ...(widest === undefined ? {} : { imageUrl: widest.url }),
    aspect: card.image.aspect,
    featured: card.featured,
    // TASK-094a · without this the card never drew its "Sponsored" label: the
    // wire carried it since P79 and the conversion dropped it.
    sponsored: card.sponsored,
    ...(promotion === undefined
      ? {}
      : {
          promotion: {
            headline: promotion.headline,
            body: promotion.body,
            ...(promotion.partner === null
              ? {}
              : { coBrandLabel: coBrandLabel(promotion.partner) }),
            // q998 · the partner's logo, beside its name.
            ...(promotion.partner === null || promotion.partnerLogo === null
              ? {}
              : { coBrandLogoUrl: promotion.partnerLogo.url }),
          },
        }),
    // q987 · the campaign's call-tracking number, drawn as a call button.
    ...(card.ad?.trackingPhone === undefined
      ? {}
      : { callHref: trackingPhoneHref(card.ad.trackingPhone) }),
    // TASK-251 · a venue's card adds Host a Party / Get a Friendly Game Going.
    ...(card.venueKind === undefined ? {} : { venueKind: card.venueKind }),
  };
}
