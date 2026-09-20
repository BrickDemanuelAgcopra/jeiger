import 'server-only';

/**
 * The Posts and Portfolio consoles' reads, and the listing's own page upgrades
 * (P82b · `PAGE-1`; feature map §25 rows 1, 2 and 3).
 *
 * ## Parsed, never cast — and the schemas had drifted
 *
 * Every answer goes through a `@jeiger/contracts` schema, the P51 rule. Writing
 * this file is what found the drift that rule exists to catch: P82a put
 * `labels` on an album and `decisionNote` on a sponsor and left both out of the
 * `.strict()` schemas beside them, and there was no post schema at all — a
 * shape nothing parses with is a shape nothing holds to the row. All three are
 * fixed in `packages/contracts/src/business-page.ts`.
 *
 * ## Which read carries an entitlement, and which does not
 *
 * None of them, and that is the API's arrangement rather than this file's
 * caution. `@Requires('portfolio')` is on **writing** an album; `@Requires`
 * appears on no posts route at all, because §29's matrix sells no posts tier
 * and the gate is `permission.marketing.manage` plus the `business_posts` flag
 * (PRD §12 q545). So a page draws its forms unconditionally and lets the write
 * answer — the P81b rule, and the reason a lapsed plan still lets a business
 * take its own post down.
 *
 * ## The dashboard's reads are under `page/`, and that is not cosmetic
 *
 * `GET /businesses/:idOrSlug/posts` is `@Public()` and its controller is
 * registered first, so a read of `…/:businessId/posts` was answered by the
 * **visitor's** route — published posts only, no review state, and `?status=`
 * refused outright. This console showed an empty list for a post it had just
 * written, and the API said 200. The owner's reads moved to `page/posts` and
 * `page/portfolio`, where nothing shadows them.
 *
 * ## The dashboard list is not the public list
 *
 * `listPosts` reads `OwnerBusinessPostSchema`: the moderator's note, the
 * instant the author chose, whether the followers were told and how far that
 * got. None of it is on the public read, and none of it should be.
 */

import {
  BusinessPageBrandingSchema,
  OwnerBusinessPostPageSchema,
  PortfolioAlbumListSchema,
  PortfolioRulesSchema,
  type BusinessPageBranding,
  type BusinessPostStatus,
  type OwnerBusinessPostPage,
  type PortfolioAlbumList,
  type PortfolioRules,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

/** What the API pages by when nothing says otherwise. */
export const POSTS_PAGE_SIZE = 50;

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}`;

/** Parse a successful read; a shape this app does not recognise is `unavailable`. */
async function parsed<T>(path: string, schema: z.ZodType<T>): Promise<ReadResult<T>> {
  const result = await readApi<unknown>(path);
  if (!result.ok) return result;
  const checked = schema.safeParse(result.data);
  return checked.success ? { ok: true, data: checked.data } : { ok: false, reason: 'unavailable' };
}

/**
 * This listing's posts, in every state the dashboard shows.
 *
 * `removed` is left out unless asked for, which is the API's own default: a
 * tombstone has no body and nothing to do, and a console whose first screen is
 * half deleted rows buries the two posts somebody came to look at.
 */
export async function listPosts(
  businessId: string,
  options: { readonly status?: readonly BusinessPostStatus[]; readonly offset?: number } = {},
): Promise<ReadResult<OwnerBusinessPostPage>> {
  const statuses = options.status ?? [];
  const query = queryString({
    limit: POSTS_PAGE_SIZE,
    offset: options.offset ?? 0,
  });
  /*
   * `status` is repeated rather than joined: the API's DTO wraps a scalar into
   * an array (P55) and splits nothing, so `?status=draft,scheduled` would
   * arrive as one unrecognised value and be refused.
   */
  const repeated = statuses.map((status) => `status=${encodeURIComponent(status)}`).join('&');
  const path = `${base(businessId)}/page/posts${query}${repeated === '' ? '' : `&${repeated}`}`;

  return parsed(path, OwnerBusinessPostPageSchema);
}

/** This listing's albums, drafts included, in the order the business set. */
export async function listAlbums(businessId: string): Promise<ReadResult<PortfolioAlbumList>> {
  return parsed(`${base(businessId)}/page/portfolio`, PortfolioAlbumListSchema);
}

/**
 * The labels, the limits and the currency the album editor explains.
 *
 * A narrow read on the owner rather than four numbers written into this app:
 * every one is a `config` row resolved at the listing's own region, and a
 * console that restated one would be wrong the day an administrator changed it
 * (the P54 rule). A refused read falls back to **no labels and no currency**,
 * which draws the "nothing is selectable yet" sentence rather than a guess.
 */
export async function portfolioRules(businessId: string): Promise<ReadResult<PortfolioRules>> {
  return parsed(`${base(businessId)}/page/portfolio/rules`, PortfolioRulesSchema);
}

/**
 * What the page currently carries, read off the public projection.
 *
 * There is no `GET /businesses/:id/page` — `PATCH` answers with the three
 * columns and the listing read carries them beside `upgrades`. So the editor
 * reads the listing, which it already does for everything else about the
 * page, and this schema is only the shape a *write* answers with.
 */
export const PageBrandingSchema = BusinessPageBrandingSchema;
export type PageBranding = BusinessPageBranding;
