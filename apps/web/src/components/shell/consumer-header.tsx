/**
 * The consumer shell's header: the design's `AppHeader` (TASK-117c · feature
 * map §0, §5) in place of the plain bar `(consumer)/layout.tsx` drew.
 *
 * Built from the Claude Design consumer-web kit as `packages/ui` ported it
 * (`consumer-web-kit.stories.tsx`, the reference rendering): `AppHeader`,
 * `SearchBar`, the UV `Switch` for Date Mode, ghost `IconButton`s for
 * notifications and messages, and the theme toggle. The kit's account slot is
 * an avatar; ours opens `AccountMenu`.
 *
 * ## What moved, and why nothing became unreachable
 *
 * The old bar listed twelve links in one wrapping row. The design splits them
 * by what they are:
 *
 * - **Sections** stay in the primary nav — Home, Groups, Talk, and for a
 *   session Events and Dating. Search is the field itself (an icon link below
 *   `md`, where the header hides the field).
 * - **Inboxes** — Notifications and Messages — are the kit's two icon buttons.
 * - **Your own pages** — Profile, Friends, Collections, Settings — and Sign out
 *   are the account menu.
 *
 * A published CMS `web` menu still replaces the built-in sections, unchanged
 * (`SiteHeaderNav`, P90b): which items a viewer sees is the API's decision.
 *
 * ## One extra read, and only for a session
 *
 * Date Mode needs `GET /me/mode/dating` (its precondition decides switch or
 * link). It runs beside the CMS menu read, and a failure draws no switch rather
 * than a wrong one — `readDatingMode` answers `undefined`.
 */

import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { APP_HEADER_NAV_LIST_CLASS, Button, Icon, IconButton, SearchBar } from '@jeiger/ui';

import { readDatingMode } from '@/actions/mode.actions';
import { BrandHomeLink } from '@/components/brand/brand-home-link';
import { SiteHeaderNav } from '@/components/cms/site-chrome';
import { SignOutButton } from '@/components/session/sign-out-button';

import { cachedPublicFlags } from '@/lib/server/cached';
import { AccountMenu } from './account-menu';
import { HeaderDateMode } from './header-date-mode';
import { HeaderFrame } from './header-frame';
import { HeaderNavLink } from './header-nav-link';

const MENU_LINK =
  'block rounded-sm px-3 py-2 type-body-sm text-foreground hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export async function ConsumerHeader({
  signedIn,
  csrf,
}: {
  readonly signedIn: boolean;
  readonly csrf: string;
}): Promise<React.JSX.Element> {
  const [t, datingMode, flags] = await Promise.all([
    getTranslations('nav'),
    signedIn ? readDatingMode() : Promise.resolve(undefined),
    // TASK-176: the greeting cards entry, only while `greeting_cards` is on.
    signedIn ? cachedPublicFlags() : Promise.resolve<Readonly<Record<string, boolean>>>({}),
  ]);

  const navigation = (
    <SiteHeaderNav
      signedIn={signedIn}
      builtIn={
        <ul className={APP_HEADER_NAV_LIST_CLASS}>
          <li>
            <HeaderNavLink href="/">{t('home')}</HeaderNavLink>
          </li>
          <li>
            <HeaderNavLink href="/groups">{t('groups')}</HeaderNavLink>
          </li>
          {/* Every one of these needs an account, so none is drawn without
              one — `proxy.ts` would bounce a signed-out visitor to `/login`,
              and a link that always redirects lies about where it goes. */}
          {signedIn ? (
            <li>
              <HeaderNavLink href="/events">{t('events')}</HeaderNavLink>
            </li>
          ) : null}
          <li>
            <HeaderNavLink href="/talk">{t('talk')}</HeaderNavLink>
          </li>
          {signedIn ? (
            <li>
              <HeaderNavLink href="/dating">{t('dating')}</HeaderNavLink>
            </li>
          ) : null}
        </ul>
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
      <IconButton asChild label={t('search')} variant="ghost" className="md:hidden">
        <Link href="/search">
          <Icon name="search" />
        </Link>
      </IconButton>
      {datingMode === undefined ? null : <HeaderDateMode csrf={csrf} initial={datingMode} />}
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
    <Button asChild>
      <Link href="/login">{t('signIn')}</Link>
    </Button>
  );

  return (
    <HeaderFrame
      brand={<BrandHomeLink />}
      navigation={navigation}
      search={search}
      actions={actions}
      account={account}
    />
  );
}
