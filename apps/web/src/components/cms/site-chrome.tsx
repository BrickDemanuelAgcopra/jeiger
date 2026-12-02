/**
 * The parts of every consumer page the CMS can edit (P90b · `CMS-1`; feature
 * map §35 rows 3, 5 and 6): the header's menu, the footer, the announcements
 * and the consent prompt.
 *
 * Each asks the API once per request at most (the per-viewer reads are
 * React-`cache`d, the anonymous menus `"use cache"`d), and each degrades to
 * something honest when the CMS has nothing to say:
 *
 * - a menu that was **never published** (`version: null`) or could not be
 *   read draws the **built-in** one the caller passes — the site's navigation
 *   must not depend on an editor having done anything;
 * - no announcements, or none readable, draws nothing;
 * - no session, or nothing to accept, draws no prompt.
 */

import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import type { LegalDocumentKind } from '@jeiger/contracts';

import { AnnouncementBanners } from '@/components/cms/announcement-banners';
import { CmsFooterNav, CmsHeaderNav } from '@/components/cms/cms-nav';
import { LegalConsent, type LegalConsentItem } from '@/components/cms/legal-consent';
import { legalDocumentsToAccept } from '@/lib/cms-view';
import {
  cmsAnnouncements,
  cmsLocale,
  cmsNavigation,
  legalDocument,
  myLegalStatus,
} from '@/lib/server/cms';

/** The header's menu, or `builtIn` when the `web` menu was never published. */
export async function SiteHeaderNav({
  signedIn,
  builtIn,
}: {
  readonly signedIn: boolean;
  readonly builtIn: React.ReactNode;
}): Promise<React.JSX.Element> {
  const menu = await cmsNavigation('web', signedIn);
  return menu === null ? <>{builtIn}</> : <CmsHeaderNav items={menu.items} />;
}

/**
 * The footer. With no published `footer` menu the built-in footer links the
 * Terms and the Privacy Policy **that are published** — a link to a legal page
 * nobody has published yet would be a link to a 404 — and the copyright line.
 * Before 2026-11-01 it was the copyright line alone, so the legal pages, once
 * live, were reachable from nowhere (owner, 2026-11-01). `/support` is a page
 * of this app, so it is always linked.
 */
export async function SiteFooter({
  signedIn,
}: {
  readonly signedIn: boolean;
}): Promise<React.JSX.Element> {
  const [t, nav, menu] = await Promise.all([
    getTranslations('cms'),
    getTranslations('nav'),
    cmsNavigation('footer', signedIn),
  ]);
  const legal = menu === null ? await publishedLegalLinks() : [];
  return (
    <footer className="border-t border-border">
      <nav
        aria-label={t('footerLabel')}
        className="mx-auto flex w-full max-w-app flex-col gap-6 px-4 py-8 text-sm sm:px-8"
      >
        {/*
         * TASK-249 (owner 2026-11-28): the community features moved here from
         * the header, whose sections are now the product catalogue. Drawn
         * whatever the CMS footer holds, so none of them is ever unreachable.
         * Events and Dating need an account — the proxy would bounce a visitor
         * to sign-in — so, as in the header before, they are drawn only with one.
         */}
        <div className="flex flex-col gap-2" data-slot="footer-explore">
          <h2 className="type-label text-foreground-muted">{nav('explore')}</h2>
          <ul className="flex flex-wrap gap-x-6 gap-y-2">
            {signedIn ? (
              <li>
                <Link href="/events" className="underline-offset-4 hover:underline">
                  {nav('events')}
                </Link>
              </li>
            ) : null}
            <li>
              <Link href="/groups" className="underline-offset-4 hover:underline">
                {nav('groups')}
              </Link>
            </li>
            <li>
              <Link href="/talk" className="underline-offset-4 hover:underline">
                {nav('talk')}
              </Link>
            </li>
            {signedIn ? (
              <li>
                <Link href="/dating" className="underline-offset-4 hover:underline">
                  {nav('dating')}
                </Link>
              </li>
            ) : null}
          </ul>
        </div>
        {/*
         * TASK-252 (q1480): the way in for a merchant, drawn whatever the CMS
         * footer holds and whether or not anybody is signed in — before it,
         * nothing on this site led to business sign-up or to Add a business.
         */}
        <div className="flex flex-col gap-2" data-slot="footer-business">
          <h2 className="type-label text-foreground-muted">{nav('forBusinesses')}</h2>
          <ul className="flex flex-wrap gap-x-6 gap-y-2">
            <li>
              <Link href="/for-business" className="underline-offset-4 hover:underline">
                {nav('forBusinessLink')}
              </Link>
            </li>
            <li>
              <Link href="/biz/add" className="underline-offset-4 hover:underline">
                {nav('addBusiness')}
              </Link>
            </li>
          </ul>
        </div>
        {menu === null ? null : <CmsFooterNav items={menu.items} />}
        {menu !== null ? null : (
          <ul className="flex flex-wrap gap-x-6 gap-y-2" data-slot="footer-legal">
            {legal.map((kind) => (
              <li key={kind}>
                <Link href={`/legal/${kind}`} className="underline-offset-4 hover:underline">
                  {t(kind === 'terms' ? 'footerTerms' : 'footerPrivacy')}
                </Link>
              </li>
            ))}
            <li>
              <Link href="/support" className="underline-offset-4 hover:underline">
                {t('footerSupport')}
              </Link>
            </li>
          </ul>
        )}
        <p className="text-foreground-muted">
          {t('copyright', { year: new Date().getUTCFullYear() })}
        </p>
      </nav>
    </footer>
  );
}

/** The built-in footer's legal documents, each only once it is published. */
async function publishedLegalLinks(): Promise<('terms' | 'privacy')[]> {
  try {
    const locale = await cmsLocale();
    const kinds = ['terms', 'privacy'] as const;
    const views = await Promise.all(kinds.map((kind) => legalDocument(kind, locale)));
    return kinds.filter((_, index) => views[index] !== null);
  } catch {
    return [];
  }
}

/** Announcements for everybody, and the consent prompt for a signed-in account. */
export async function SiteNotices({
  signedIn,
  csrf,
}: {
  readonly signedIn: boolean;
  readonly csrf: string;
}): Promise<React.JSX.Element | null> {
  const [announcements, consent] = await Promise.all([
    cmsAnnouncements(),
    signedIn ? consentItems() : Promise.resolve([]),
  ]);
  if (announcements.length === 0 && consent.length === 0) return null;

  return (
    <div className="mx-auto flex w-full max-w-app flex-col gap-2 px-4 pt-4 sm:px-8">
      <LegalConsent items={consent} csrf={csrf} />
      <AnnouncementBanners announcements={announcements} />
    </div>
  );
}

/** What to ask this account to accept, with each document's title and "what changed". */
async function consentItems(): Promise<LegalConsentItem[]> {
  const pending = legalDocumentsToAccept(await myLegalStatus());
  if (pending.length === 0) return [];
  const locale = await cmsLocale();
  return Promise.all(
    pending.map(async ({ kind, version }) => {
      const document = await readable(kind, locale);
      // A cached copy older than the version being asked for says nothing
      // about *that* version, so only its title is borrowed.
      const current = document?.version === version ? document : null;
      return {
        kind,
        version,
        title: document?.title ?? null,
        changeSummary: current?.changeSummary ?? null,
      };
    }),
  );
}

async function readable(kind: LegalDocumentKind, locale: string) {
  try {
    return await legalDocument(kind, locale);
  } catch {
    return null;
  }
}
