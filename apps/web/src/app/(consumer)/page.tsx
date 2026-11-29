/**
 * `/` — the Pinterest-style product masonry home feed (`HOME-1`..`HOME-4`,
 * `HOME-7`; PDD §7; feature map §6).
 *
 * ## One request renders the whole page
 *
 * `GET /feed/masonry` answers with the cards, the administrator's column
 * ladder, this caller's action availability and any CMS bands together —
 * `MasonryPageSchema`'s header explains the choice — so this page has a single
 * `await` before it can paint.
 *
 * ## The flag being off is a state this page renders, not an error
 *
 * `masonry_home_v2` ships **off**, like every flag, and the endpoint answers
 * 403 `reason: 'flag'`. Its own Swagger says what to do — *"render the v1 home
 * page rather than an error"* — and that is the `<PreMasonryHome>` below: the
 * shell P28 shipped, with the sign-in and Create Date Event affordances intact.
 * An error boundary on the landing page because a rollout flag has not been
 * turned on would be the worst possible reading of `FLAG-1`.
 *
 * ## It is the landing page for signed-out visitors
 *
 * `/` is public in `lib/routes.ts`, which is why `/flags/evaluate` is
 * `@Public()` on the API. A visitor with no session sees the feed and a prompt
 * to create an account; they do not see a redirect. What changes is the card
 * menu: `SIGNED_OUT_AVAILABILITY` leaves open, share and visit as they are and
 * draws the six that write something unmarked, each leading to sign-in (Create
 * Event's two children since q1254, TASK-200).
 *
 * ## Filtered by the catalogue (TASK-249)
 *
 * `?category=<root>&sub=<kind>` narrows the masonry to one root (and every
 * kind under it — the API resolves the subtree) or one kind. The chips above
 * the grid are links to those addresses, and the unfiltered page opens with
 * "Browse by category". An address naming no category is the whole feed.
 * Every card is the same masonry card with the same menu — a basketball court
 * leads to Create Event and Set Up a Date exactly as a bakery's loaf does.
 *
 * ## No `<Suspense>` around the feed, deliberately
 *
 * P28 recorded why this app has no `app/loading.tsx`: Next 16.3.4 emits the
 * loading boundary's chunk without a CSP nonce. The same applies to a streamed
 * Suspense boundary here. The feed read is one internal call on the cluster
 * network, so the page blocks on it and the skeleton lives *inside* the client
 * component, where it belongs anyway — it is the infinite scroller's, not the
 * page's.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';
import {
  unpayableBusinessIds,
  type MasonryPage,
  type ReviewOfTheDay as ReviewOfTheDayPick,
} from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { Gate } from '@/components/can/gate';
import { CategoryRail, CategoryTiles } from '@/components/feed/category-rail';
import { FeedSections } from '@/components/feed/feed-sections';
import { MasonryFeed } from '@/components/feed/masonry-feed';
import { ReviewOfTheDayBand } from '@/components/reviews/review-of-the-day';
import { can } from '@/lib/server/can';
import { cmsPathMetadata } from '@/lib/server/cms-metadata';
import { reviewOfTheDay } from '@/lib/server/content';
import { csrfToken } from '@/lib/server/csrf';
import {
  cardAvailability,
  cardCreateEventDenials,
  cardQuotaResets,
  FEED_DISABLED,
  masonryPage,
  SIGNED_OUT_AVAILABILITY,
} from '@/lib/server/feed';
import { hasSessionCookie } from '@/lib/server/session';
import { productCategories } from '@/lib/server/taxonomy';
import { sectionGroupsOf, selectedCategory } from '@/lib/product-categories';
import { viewerStateFor } from '@/lib/server/viewer-state';

/** The CMS's SEO entry for `/`, when an editor wrote one (P90b · §35 row 3). */
export async function generateMetadata(): Promise<Metadata> {
  return cmsPathMetadata('/');
}

export default async function HomePage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [params, tree] = await Promise.all([searchParams, productCategories()]);
  const selection = selectedCategory(tree, params['category'], params['sub']);

  const [t, signedIn, csrf, page, dayReview] = await Promise.all([
    getTranslations('home'),
    hasSessionCookie(),
    csrfToken(),
    masonryPage(selection === null ? {} : { categoryId: selection.categoryId }),
    /*
     * `REV-2`'s Review of the Day (P85c's route, P85f's surface).
     *
     * Read **before** the flag branch and rendered on both sides of it, for
     * the reason the branch exists at all: `masonry_home_v2` ships off, like
     * every flag, so a band that only appeared above the grid would be
     * invisible on a fresh deployment. It is public, so a signed-out visitor
     * sees it too.
     *
     * `null` is the ordinary state until the nightly pass has run, and it is
     * a section this page leaves out rather than an error.
     */
    reviewOfTheDay(),
  ]);

  if (page === FEED_DISABLED) {
    return <PreMasonryHome signedIn={signedIn} dayReview={dayReview} />;
  }

  /*
   * TASK-250b (owner 2026-11-29: "categorized and placed where they belong …
   * headings for each categories"): the whole home page is one section per
   * root, and a chosen root is one section per kind — each its own heading and
   * a few cards, read with that category's filter. A kind chosen, or a page
   * whose catalogue answers no cards in any section (a database with no
   * product roots), is the one feed as before.
   */
  const groups = sectionGroupsOf(tree, selection);
  const sections = (
    await Promise.all(
      groups.map(async (group) => {
        const read = await masonryPage({ categoryId: group.leaf.id, limit: SECTION_CARDS });
        return read === FEED_DISABLED || read.items.length === 0
          ? null
          : { leaf: group.leaf, href: group.href, page: read };
      }),
    )
  ).filter((section) => section !== null);

  // TASK-182 (q1292): the viewer's like, Wishlist and rating for this page, in
  // one call, so a liked card renders liked. Signed out it is not asked.
  const shownIds =
    sections.length > 0
      ? sections.flatMap((section) => section.page.items.map((item) => item.productId))
      : page.items.map((item) => item.productId);
  const viewer = signedIn ? await viewerStateFor(shownIds) : null;

  const feedProps = (shown: MasonryPage) => ({
    csrf,
    signedIn,
    columns: shown.columns,
    /*
     * A signed-out visitor's availability is decided here rather than
     * fetched: `can()` resolves every gated key to denied for a caller with
     * no identity, so asking would spend a round trip to learn what the
     * absence of a cookie already says.
     */
    availability: signedIn ? cardAvailability(shown.actions) : SIGNED_OUT_AVAILABILITY,
    quotaResets: signedIn ? cardQuotaResets(shown.actions) : {},
    // q1254: signed out there is nobody to refuse, so nothing is disabled.
    createDenials: signedIn ? cardCreateEventDenials(shown.actions) : {},
    initialUnpayable: unpayableBusinessIds(shown),
    initialViewer: viewer,
  });

  return (
    <div className="flex flex-col gap-6">
      {/*
       * The kit's hero (TASK-117s · `ui_kits/consumer-web`): the headline.
       * TASK-250 (owner, 2026-11-29): no Create event button here — the home
       * page is the catalogue, and an event starts from a card's menu.
       */}
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="flex flex-col gap-2">
          <h1 className="type-h1 text-pretty">
            {selection === null ? t('title') : (selection.child?.name ?? selection.root.name)}
          </h1>
          <p className="text-foreground-muted">
            {selection === null
              ? t('subtitle')
              : selection.child === null
                ? t('categorySubtitle', { category: selection.root.name })
                : t('subcategorySubtitle', {
                    category: selection.root.name,
                    subcategory: selection.child.name,
                  })}
          </p>
          {signedIn ? null : (
            <p className="text-sm text-foreground-muted">
              {t('signedOutCta')}{' '}
              <Link href="/register" className="underline underline-offset-4">
                {t('signedOutLink')}
              </Link>
            </p>
          )}
        </div>
      </div>

      <CategoryRail
        tree={tree}
        selection={selection}
        label={t('categoriesLabel')}
        allLabel={t('allChip')}
        allOfLabel={selection === null ? '' : t('allOf', { category: selection.root.name })}
      />

      {selection === null ? (
        <>
          {dayReview === null ? null : <ReviewOfTheDayBand pick={dayReview} />}

          {/* Position 0 is above the grid: the CMS's live bands (P90), drawn by kind (P90b, q735). */}
          <FeedSections sections={page.sections} position={0} />

          <CategoryTiles
            tree={tree}
            heading={t('browseByCategory')}
            moreLabel={(count) => t('moreKinds', { count })}
          />

          {sections.length === 0 ? <h2 className="type-h3">{t('everythingHeading')}</h2> : null}
        </>
      ) : null}

      {sections.map((section) => {
        const name = section.leaf.name;
        const headingId = `category-section-${section.leaf.slug}`;
        return (
          <section
            key={section.leaf.id}
            aria-labelledby={headingId}
            data-slot="category-section"
            className="flex flex-col gap-3"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h2 id={headingId} className="type-h3">
                {name}
              </h2>
              <Link
                href={section.href}
                className="text-sm underline underline-offset-4"
                aria-label={t('seeAllOf', { category: name })}
              >
                {t('seeAll')}
              </Link>
            </div>
            <MasonryFeed
              {...feedProps(section.page)}
              categoryId={section.leaf.id}
              initialItems={section.page.items}
              initialCursor={null}
              initialHasMore={false}
              gridLabel={t('sectionGridLabel', { category: name })}
              bounded
            />
          </section>
        );
      })}

      {sections.length === 0 && selection !== null && page.items.length === 0 ? (
        <section className={glassPanel('flex flex-col items-start gap-3 p-6')}>
          <p>{t('categoryEmpty', { category: selection.child?.name ?? selection.root.name })}</p>
          <Button asChild variant="secondary">
            <Link href="/">{t('categoryEmptyBack')}</Link>
          </Button>
        </section>
      ) : null}

      {sections.length === 0 ? (
        <MasonryFeed
          // A different filter is a different feed: a fresh cursor and fresh cards.
          key={selection?.categoryId ?? 'all'}
          {...feedProps(page)}
          {...(selection === null ? {} : { categoryId: selection.categoryId })}
          initialItems={page.items}
          initialCursor={page.nextCursor}
          initialHasMore={page.hasMore}
        />
      ) : null}
    </div>
  );
}

/** Cards a category section shows; its "See all" opens the whole filtered feed. */
const SECTION_CARDS = 8;

/**
 * The home page before the masonry — what `masonry_home_v2` being off looks
 * like.
 *
 * This is P28's page, kept rather than deleted, because "render the v1 home
 * page" needs a v1 home page to exist. The `Gate` on `event.create.date` is the
 * same end-to-end demonstration of the `can()` path it always was: the decision
 * is resolved server-side and passed in, so the control is correct on first
 * paint with no request.
 */
async function PreMasonryHome({
  signedIn,
  dayReview,
}: {
  readonly signedIn: boolean;
  readonly dayReview: ReviewOfTheDayPick | null;
}): Promise<React.JSX.Element> {
  const [t, nav] = await Promise.all([getTranslations('home'), getTranslations('nav')]);

  // Anonymous callers resolve to denied, so the question is only worth asking
  // when there is somebody to ask about.
  const createDateEvent = signedIn ? await can('event.create.date') : undefined;

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <h1 className="type-h1">{t('title')}</h1>
        <p className="text-foreground-muted">{t('subtitle')}</p>

        {signedIn ? (
          <Gate
            feature="event.create.date"
            initial={createDateEvent}
            upgrade={
              <Button asChild variant="secondary">
                <Link href="/settings">{t('upgradeToCreateDateEvent')}</Link>
              </Button>
            }
          >
            <Button asChild>
              <Link href="/events/new">{t('createDateEvent')}</Link>
            </Button>
          </Gate>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-foreground-muted">{t('signedOutCta')}</p>
            <Button asChild className="self-start">
              <Link href="/register">{nav('register')}</Link>
            </Button>
          </div>
        )}
      </section>

      {dayReview === null ? null : <ReviewOfTheDayBand pick={dayReview} />}

      <section aria-labelledby="feed-heading" className={glassPanel('p-8 text-center')}>
        <h2 id="feed-heading" className="type-h3">
          {t('feedUnavailable')}
        </h2>
        <p className="text-sm text-foreground-muted">{t('feedUnavailableDetail')}</p>
        <Button asChild variant="secondary" className="mt-4">
          <Link href="/search">{t('browseInstead')}</Link>
        </Button>
      </section>
    </div>
  );
}
