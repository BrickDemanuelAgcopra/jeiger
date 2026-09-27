/**
 * The CMS, as the phone reads it (TASK-094h · `CMS-1`; P90a's API, the phone's
 * twin of the web's `lib/server/cms.ts`, P90b; ADR-116).
 *
 * ## Nothing is cached here
 *
 * The web caches pages and legal texts in each server's memory and has the API
 * push a revalidation after a publish. The phone has no such cache to expire:
 * every screen reads on focus (`client.ts` explains why there is no cache
 * layer), so a publish is on the next open of the screen.
 *
 * ## The language is the API's choice
 *
 * No `locale` is sent. The phone has no message catalogue (its words are
 * English), so the API serves the viewer's region's default language and falls
 * back to the platform's — the same answer a request from nowhere gets. The
 * served `locale` comes back on every document and is what an acceptance
 * records, so "the language the text was read in" is true (PRD §12 q853).
 *
 * ## Failures, by what a screen can do with them
 *
 * A **page or a legal document** is the screen's whole subject: a 404 is a real
 * answer (`null`, "not published"), anything else throws and the screen offers
 * a retry. A **menu**, the **announcements** and **`/me/legal`** decorate a
 * screen somebody came to for something else, so every failure is "nothing to
 * draw" — the phone has its own tabs to fall back to, and a consent prompt that
 * cannot be read is one that informs nobody of anything, which `needsAcceptance`
 * is allowed to do (it blocks nothing, q728).
 */

import {
  CmsAnnouncementListSchema,
  CmsNavigationViewSchema,
  CmsPageViewSchema,
  LegalAcceptanceSchema,
  LegalDocumentViewSchema,
  MyLegalStatusSchema,
  type CmsAnnouncementView,
  type CmsNavMenu,
  type CmsNavNode,
  type CmsPageView,
  type LegalAcceptance,
  type LegalDocumentKind,
  type LegalDocumentView,
  type MyLegalStatus,
} from '@jeiger/contracts';

import { clientPlatform } from '../platform';
import { ApiError, api, query } from './client';
import { mediaItem } from './media';

/** A read whose 404 means "not published" and whose other failures throw. */
async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 404) return null;
    throw caught;
  }
}

/** `GET /cms/pages/:slug` — a live page, or `null` when there is none by that slug. */
export async function cmsPage(slug: string): Promise<CmsPageView | null> {
  return orNull(async () =>
    api({ path: `/cms/pages/${encodeURIComponent(slug)}` }, CmsPageViewSchema),
  );
}

/** `GET /cms/legal/:kind` — the current version, or `null` when never published. */
export async function legalDocument(kind: LegalDocumentKind): Promise<LegalDocumentView | null> {
  return orNull(async () => api({ path: `/cms/legal/${kind}` }, LegalDocumentViewSchema));
}

/** `GET /cms/legal/:kind/versions/:version` — the text somebody accepted. */
export async function legalDocumentVersion(
  kind: LegalDocumentKind,
  version: number,
): Promise<LegalDocumentView | null> {
  return orNull(async () =>
    api({ path: `/cms/legal/${kind}/versions/${String(version)}` }, LegalDocumentViewSchema),
  );
}

/**
 * `GET /cms/navigation/:menu` — the items **this viewer** sees (the API decided
 * by the session, the plan, the country, the flags and the platform). A menu
 * never published, or unreadable, is no items: the phone's own tabs are its
 * built-in navigation.
 */
export async function navigationMenu(menu: CmsNavMenu): Promise<readonly CmsNavNode[]> {
  const platform = clientPlatform();
  try {
    const view = await api(
      { path: `/cms/navigation/${menu}${query({ platform })}`, platform },
      CmsNavigationViewSchema,
    );
    return view.items;
  } catch {
    return [];
  }
}

/** `GET /cms/announcements` — the ones live now for this viewer; none on any failure. */
export async function announcements(): Promise<readonly CmsAnnouncementView[]> {
  const platform = clientPlatform();
  try {
    const list = await api(
      { path: `/cms/announcements${query({ platform })}`, platform },
      CmsAnnouncementListSchema,
    );
    return list.items;
  } catch {
    return [];
  }
}

/** `GET /me/legal` — where this account stands; `null` when it could not be read. */
export async function myLegalStatus(): Promise<MyLegalStatus | null> {
  try {
    return await api({ path: '/me/legal' }, MyLegalStatusSchema);
  } catch {
    return null;
  }
}

/**
 * `POST /me/legal/acceptances` — accept the version the person was shown.
 *
 * Idempotent by construction (one row per account, kind and version), so no
 * idempotency key. Throws on a refusal; a `409 version_not_current` means an
 * editor published again after the prompt was drawn, and the caller says so
 * rather than recording agreement to a text nobody showed them.
 */
export async function acceptLegalDocument(input: {
  readonly kind: LegalDocumentKind;
  readonly version: number;
  /** The locale the document was served in, when the screen read it. */
  readonly locale: string | null;
}): Promise<LegalAcceptance> {
  return api(
    {
      method: 'POST',
      path: '/me/legal/acceptances',
      body: {
        kind: input.kind,
        version: input.version,
        ...(input.locale === null ? {} : { locale: input.locale }),
        platform: clientPlatform(),
      },
    },
    LegalAcceptanceSchema,
  );
}

/** Whether a refusal of an acceptance is "a newer version exists". */
export function isStaleVersion(caught: unknown): boolean {
  return caught instanceof ApiError && caught.status === 409;
}

/** A picture a CMS body names, ready to draw. */
export interface CmsImage {
  readonly url: string;
  readonly width: number;
  readonly height: number;
}

/**
 * A body's `image` block, resolved (`GET /media/:id`, a `cms` item).
 *
 * `null` — draw the caption alone — when the item cannot be read, is not
 * approved, has no still rung, or is **sensitive**: a page body has no room
 * for a cover's controls, so a picture the Private Detector covered is dropped
 * rather than drawn unasked (the web's `drawableUnasked`, q633).
 */
export async function cmsImage(mediaId: string): Promise<CmsImage | null> {
  try {
    const item = await mediaItem(mediaId);
    if (item.sensitive || item.status !== 'approved') return null;
    const rung = item.variants.large ?? item.variants.medium ?? item.variants.small;
    const url = rung?.signedUrl ?? rung?.url;
    if (rung === undefined || url === undefined) return null;
    return { url, width: rung.width, height: rung.height };
  } catch {
    return null;
  }
}
