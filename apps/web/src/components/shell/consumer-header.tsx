/**
 * The consumer shell's header: the design's `AppHeader` (TASK-117c · feature
 * map §0, §5) in place of the plain bar `(consumer)/layout.tsx` drew.
 *
 * Built from the Claude Design consumer-web kit as `packages/ui` ported it
 * (`consumer-web-kit.stories.tsx`, the reference rendering): `AppHeader`,
 * `SearchBar`, ghost `IconButton`s for notifications and messages, and the
 * theme toggle. TASK-250 (owner, 2026-11-29): no Date Mode switch or "Set up
 * Date Mode" link — setting up a date no longer needs the mode switched on
 * (PRD §12 q1477), and the switch for the dating deck stays in Settings. The kit's account slot is
 * an avatar; ours opens `AccountMenu`.
 *
 * ## What moved, and why nothing became unreachable
 *
 * The old bar listed twelve links in one wrapping row. The design splits them
 * by what they are:
 *
 * - **Sections** are the product catalogue (TASK-249, owner 2026-11-28):
 *   Home and the category menus `HeaderCategoryNav` draws. Groups, Talk,
 *   Events and Dating are features built on the catalogue, and moved to the
 *   footer's Explore row. Search is the field itself (an icon link below `md`,
 *   where the header hides the field).
 * - **Inboxes** — Notifications and Messages — are the kit's two icon buttons.
 * - **Your own pages** — Profile, Friends, Collections, Settings — and Sign out
 *   are the account menu.
 *
 * A published CMS `web` menu still replaces the built-in sections, unchanged
 * (`SiteHeaderNav`, P90b): which items a viewer sees is the API's decision.
 *
 */

import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Button, Icon, IconButton, SearchBar } from '@jeiger/ui';

import { BrandHomeLink } from '@/components/brand/brand-home-link';
import { SiteHeaderNav } from '@/components/cms/site-chrome';
import { SignOutButton } from '@/components/session/sign-out-button';

import { cachedPublicFlags } from '@/lib/server/cached';
import { productCategories } from '@/lib/server/taxonomy';
import { AccountMenu } from './account-menu';
import { HeaderCategoryNav } from './header-category-nav';
import { HeaderFrame } from './header-frame';

const MENU_LINK =
  'block rounded-sm px-3 py-2 type-body-sm text-foreground hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export async function ConsumerHeader({
  signedIn,
  csrf,
}: {
  readonly signedIn: boolean;
  readonly csrf: string;
}): Promise<React.JSX.Element> {
  const [t, flags, tree] = await Promise.all([
    getTranslations('nav'),
    // TASK-176: the greeting cards entry, only while `greeting_cards` is on.
    signedIn ? cachedPublicFlags() : Promise.resolve<Readonly<Record<string, boolean>>>({}),
    // TASK-249: the catalogue's roots and kinds, cached for hours.
    productCategories(),
  ]);

  const navigation = (
    <SiteHeaderNav
      signedIn={signedIn}
      // TASK-249: the catalogue's roots and kinds; Events, Groups, Talk and
      // Dating moved to the footer's Explore row.
      builtIn={
        <HeaderCategoryNav
          tree={tree}
          t={{
            home: t('home'),
            categories: t('categories'),
            allCategories: t('allCategories'),
            everything: t('everything'),
            allOf: (category) => t('allOf', { category }),
          }}
        />
      }
    />
  );

  // A GET form, so search works before any script has loaded.
  const search = (
    <form action="/search" method="get">
      <SearchBar name="q" label={t('search')} placeholder={t('searchPlaceholder')} />
    </form>
  );

  const actions = (
    <>
      <IconButton
        asChild
        label={t('search')}
        variant="ghost"
        // 32 px below 380 px, like the theme toggle (TASK-252b): one header row on a 360 px phone.
        className="md:hidden max-[379px]:size-8"
      >
        <Link href="/search">
          <Icon name="search" />
        </Link>
      </IconButton>
      {signedIn ? (
        <>
          <IconButton asChild label={t('notifications')} variant="ghost">
            <Link href="/notifications">
              <Icon name="bell" />
            </Link>
          </IconButton>
          <IconButton asChild label={t('messages')} variant="ghost">
            <Link href="/messages">
              <Icon name="message-circle" />
            </Link>
          </IconButton>
        </>
      ) : null}
    </>
  );

  /*
   * TASK-252b (owner, 2026-12-02: "businesses are your business — they should
   * be centerfold"): the way in for a merchant sits beside Sign in (and beside
   * the account menu once signed in), not only in the footer. Below `sm` the
   * label shortens so the brand, the icons and both buttons keep one row; the
   * accessible name is the full sentence at every width.
   * It is the header's one orange (primary) button (owner, 2026-12-02).
   */
  const listBusiness = (
    <Button asChild className="max-sm:h-8 max-sm:px-3">
      <Link href="/for-business" aria-label={t('listBusiness')} data-slot="header-list-business">
        <Icon name="building-2" className="hidden sm:inline-block" />
        <span className="sm:hidden">{t('listBusinessShort')}</span>
        <span className="hidden sm:inline">{t('listBusiness')}</span>
      </Link>
    </Button>
  );

  const account = signedIn ? (
    <AccountMenu label={t('account')}>
      <ul className="flex flex-col">
        <li>
          <Link href="/profile" className={MENU_LINK}>
            {t('profile')}
          </Link>
        </li>
        <li>
          <Link href="/friends" className={MENU_LINK}>
            {t('friends')}
          </Link>
        </li>
        <li>
          <Link href="/collections" className={MENU_LINK}>
            {t('collections')}
          </Link>
        </li>
        <li>
          <Link href="/games" className={MENU_LINK}>
            {t('games')}
          </Link>
        </li>
        <li>
          <Link href="/games/practice" className={MENU_LINK}>
            {t('practice')}
          </Link>
        </li>
        {/* TASK-244e · `TRN-9`: only while `tournaments` is on. */}
        {flags['tournaments'] === true ? (
          <li>
            <Link href="/tournaments" className={MENU_LINK}>
              {t('tournaments')}
            </Link>
          </li>
        ) : null}
        {flags['greeting_cards'] === true ? (
          <li>
            <Link href="/cards" className={MENU_LINK}>
              {t('cards')}
            </Link>
          </li>
        ) : null}
        <li>
          <Link href="/settings" className={MENU_LINK}>
            {t('settings')}
          </Link>
        </li>
      </ul>
      <div className="border-t border-border pt-1">
        <SignOutButton csrf={csrf} className="w-full justify-start px-3" />
      </div>
    </AccountMenu>
  ) : (
    // TASK-252b (owner, 2026-12-02): the orange action is List your business;
    // Sign in beside it is the neutral glass button.
    // Compact below `sm` like List your business, so the pair fits one row (TASK-252b).
    <Button asChild variant="secondary" className="max-sm:h-8 max-sm:px-3">
      <Link href="/login">{t('signIn')}</Link>
    </Button>
  );

  return (
    <HeaderFrame
      brand={<BrandHomeLink />}
      navigation={navigation}
      search={search}
      actions={actions}
      account={
        <>
          {listBusiness}
          {account}
        </>
      }
    />
  );
}
