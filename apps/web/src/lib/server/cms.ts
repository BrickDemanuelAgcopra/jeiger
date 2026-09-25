import 'server-only';

/**
 * The CMS's reads (P90b · `CMS-1`; ADR-116, PRD §12 q732).
 *
 * ## Two kinds of read, and the line between them is the viewer
 *
 * **Cached** — pages, legal documents, SEO entries and the **anonymous**
 * menus. Each is identical for everybody who asks with the same arguments, so
 * each is a `"use cache"` scope tagged with `cmsCacheTag.*` — the tags the API
 * pushes after a publish (`cmsCacheTagsFor`), one function on both sides so a
 * tag cannot be spelt two ways. `POST /api/revalidate` expires them.
 *
 * **Per viewer, never cached** — a signed-in viewer's menu (its items are
 * decided by user type, role and plan) and the announcements (decided by the
 * same rule, for everybody). A `"use cache"` scope cannot read the session
 * (`cached.ts`' rule), and a menu keyed on nothing would hand one person's
 * Pro links to the next visitor. These use React's per-request `cache`, so a
 * page that draws the header and the footer asks once each.
 *
 * ## An anonymous menu is keyed on the country
 *
 * A menu item may name countries, and a flag it names may be targeted by
 * country, so "anonymous" is not "identical everywhere". The edge's
 * `cf-ipcountry` is read **outside** the cached scope and passed in as an
 * argument, which makes it part of the cache key, and forwarded to the API as
 * the edge header it came from. A flag targeted at a *city* resolves off for
 * that read (the city is not forwarded, or the key would be one entry per
 * city) — the item is then hidden from a signed-out visitor, which is the
 * direction the visibility rule already fails in.
 *
 * ## Failures
 *
 * A 404 is a real answer ("never published") and is cached as `null`. Any
 * other failure **throws out of the cached scope**, so nothing is cached, and
 * the caller decides: a page shows its error boundary, while a menu falls back
 * to the built-in one and an announcement list to nothing.
 */

import { cacheLife, cacheTag } from 'next/cache';
import { headers } from 'next/headers';
import { cache } from 'react';
import { getLocale } from 'next-intl/server';
import type { z } from 'zod';
import {
  CmsAnnouncementListSchema,
  CmsNavigationViewSchema,
  CmsPageViewSchema,
  CmsSeoViewSchema,
  CmsSlugSchema,
  LegalDocumentViewSchema,
  MyLegalStatusSchema,
  cmsCacheTag,
  type CmsAnnouncementView,
  type CmsNavMenu,
  type CmsNavigationView,
  type CmsPageView,
  type CmsSeoView,
  type LegalDocumentKind,
  type LegalDocumentView,
  type MyLegalStatus,
} from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

/** The language a CMS read asks for: this request's, which the API falls back from once. */
export async function cmsLocale(): Promise<string> {
  return getLocale();
}

/** `?locale=…&…`, built once so every read spells its query the same way. */
function query(locale: string, extra: Readonly<Record<string, string>> = {}): string {
  return new URLSearchParams({ locale, ...extra }).toString();
}

/** A read that answers `null` for a 404 and throws for everything else. */
async function readOrNull<S extends z.ZodType>(
  schema: S,
  path: string,
): Promise<z.infer<S> | null> {
  try {
    return schema.parse(await apiFetch<unknown>({ path }));
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/*
 * ---------------------------------------------------------------------------
 * Cached — identical for everybody who asks with the same arguments
 * ---------------------------------------------------------------------------
 */

/**
 * One live page, or `null`. `hours`: a publish pushes the tag, so the lifetime
 * only bounds staleness on a deployment with no push configured.
 */
export async function cmsPage(slug: string, locale: string): Promise<CmsPageView | null> {
  // A slug that could never exist costs no request and no cache entry.
  if (!CmsSlugSchema.safeParse(slug).success) return null;
  return cachedPage(slug, locale);
}

async function cachedPage(slug: string, locale: string): Promise<CmsPageView | null> {
  'use cache';
  cacheLife('hours');
  cacheTag(cmsCacheTag.page(slug));
  return readOrNull(CmsPageViewSchema, `/cms/pages/${slug}?${query(locale)}`);
}

/** The current version of a legal document, or `null` when it was never published. */
export async function legalDocument(
  kind: LegalDocumentKind,
  locale: string,
): Promise<LegalDocumentView | null> {
  'use cache';
  cacheLife('hours');
  cacheTag(cmsCacheTag.legal(kind));
  return readOrNull(LegalDocumentViewSchema, `/cms/legal/${kind}?${query(locale)}`);
}

/**
 * One published version. Tagged like the current one: a new publish flips an
 * older version's `superseded`, so it has to be read again too.
 */
export async function legalDocumentVersion(
  kind: LegalDocumentKind,
  version: number,
  locale: string,
): Promise<LegalDocumentView | null> {
  'use cache';
  cacheLife('hours');
  cacheTag(cmsCacheTag.legal(kind));
  return readOrNull(
    LegalDocumentViewSchema,
    `/cms/legal/${kind}/versions/${String(version)}?${query(locale)}`,
  );
}

/**
 * The SEO an editor wrote for a path no page owns (the home page, search), or
 * `null`. Every entry shares one tag — a path is not put in a tag.
 */
export async function cmsSeo(path: string, locale: string): Promise<CmsSeoView | null> {
  try {
    return await cachedSeo(path, locale);
  } catch {
    // Metadata is never worth an error page: the layout's defaults stand.
    return null;
  }
}

async function cachedSeo(path: string, locale: string): Promise<CmsSeoView | null> {
  'use cache';
  cacheLife('hours');
  cacheTag(cmsCacheTag.seo);
  return readOrNull(CmsSeoViewSchema, `/cms/seo?${query(locale, { path })}`);
}

/**
 * A menu as a signed-out visitor from `country` sees it.
 *
 * `minutes` rather than `hours`, for `cachedPublicFlags`' reason: an item
 * may be gated on a flag, and a flag flip is something an operator watches
 * take effect. The tag still makes a publish immediate.
 */
async function cachedAnonymousMenu(
  menu: CmsNavMenu,
  locale: string,
  country: string | null,
): Promise<CmsNavigationView> {
  'use cache';
  cacheLife('minutes');
  cacheTag(cmsCacheTag.nav(menu));
  return CmsNavigationViewSchema.parse(
    await apiFetch<unknown>({
      path: `/cms/navigation/${menu}?${query(locale, { platform: 'web' })}`,
      ...(country === null ? {} : { forward: { geo: { 'cf-ipcountry': country } } }),
    }),
  );
}

/*
 * ---------------------------------------------------------------------------
 * Per viewer — never cached across requests
 * ---------------------------------------------------------------------------
 */

/** The edge's country for this request, if it looks like one. */
async function edgeCountry(): Promise<string | null> {
  const value = (await headers()).get('cf-ipcountry');
  return value !== null && /^[A-Z]{2}$/u.test(value) ? value : null;
}

const signedInMenu = cache(
  async (menu: CmsNavMenu, locale: string, token: string): Promise<CmsNavigationView> =>
    CmsNavigationViewSchema.parse(
      await apiFetch<unknown>({
        path: `/cms/navigation/${menu}?${query(locale, { platform: 'web' })}`,
        accessToken: token,
        forward: await forwardedFromHeaders(),
      }),
    ),
);

/**
 * A menu as this viewer sees it, or `null` when the surface should draw its
 * **built-in** menu: the menu was never published (`version: null`) or it
 * could not be read. An empty published menu is a menu, and draws nothing.
 */
export async function cmsNavigation(
  menu: CmsNavMenu,
  signedIn: boolean,
): Promise<CmsNavigationView | null> {
  try {
    const locale = await cmsLocale();
    const token = signedIn ? await accessToken() : undefined;
    const view =
      token === undefined
        ? await cachedAnonymousMenu(menu, locale, await edgeCountry())
        : await signedInMenu(menu, locale, token);
    return view.version === null ? null : view;
  } catch {
    return null;
  }
}

/**
 * The announcements live now for this viewer. Per request for everybody —
 * even a signed-out visitor's depend on the country — and empty on any
 * failure: a banner is never worth an error page.
 */
export const cmsAnnouncements = cache(async (): Promise<readonly CmsAnnouncementView[]> => {
  try {
    const locale = await cmsLocale();
    const token = await accessToken();
    const list = CmsAnnouncementListSchema.parse(
      await apiFetch<unknown>({
        path: `/cms/announcements?${query(locale, { platform: 'web' })}`,
        accessToken: token,
        forward: await forwardedFromHeaders(),
      }),
    );
    return list.items;
  } catch {
    return [];
  }
});

/**
 * Where this account stands on each legal document, or `null` when there is no
 * session or it could not be read. Informs and blocks nothing (q728).
 */
export const myLegalStatus = cache(async (): Promise<MyLegalStatus | null> => {
  const token = await accessToken();
  if (token === undefined) return null;
  try {
    return MyLegalStatusSchema.parse(
      await apiFetch<unknown>({
        path: '/me/legal',
        accessToken: token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch {
    return null;
  }
});
