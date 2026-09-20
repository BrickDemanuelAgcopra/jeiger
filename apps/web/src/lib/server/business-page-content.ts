import 'server-only';

/**
 * A listing's posts and its portfolio, as a visitor reads them
 * (P82b · `PAGE-1`; feature map §25 rows 2 and 3, "Read" and "View").
 *
 * Both routes are `@Public()` and both are **parsed, never cast** — the P51
 * rule, and the reason the `.strict()` schemas they parse with had to be
 * repaired first: P82a put `labels` on an album and left it off
 * `PortfolioAlbumSchema`, and wrote no post schema at all.
 *
 * ## Two different ways of answering "you cannot see this"
 *
 * The API distinguishes them and so does this file:
 *
 * - **the portfolio** returns `{ items: [] }` when the owner no longer holds
 *   `portfolio`, because the albums are kept and simply not rendered — a
 *   rendering decision, not a deletion (ADR-090 §2);
 * - **the posts** return an empty page when the `business_posts` flag is off,
 *   for the same reason.
 *
 * Neither is a 403, so neither is a `Refused` here. An empty section is the
 * honest answer: a visitor is not being denied a capability, there is simply
 * nothing on this page to show them.
 *
 * ## A single post is found in the list
 *
 * There is no `GET /businesses/:idOrSlug/posts/:postId` — `businessPostPath`
 * promises `/biz/:slug/posts/:postId` and the notification copy already links
 * there, so {@link publishedPost} pages the public list until it finds the row
 * or runs out. Bounded by {@link MAX_POST_SCAN}: `business.posts_max_live`
 * defaults to 50, so one page of 100 covers every real listing, and the scan
 * exists so a platform that raised that number does not quietly start
 * 404-ing links it sent. Recorded as a missing narrow read rather than papered
 * over by fetching one page and hoping.
 */

import {
  PortfolioAlbumListSchema,
  PublicBusinessPostPageSchema,
  type PortfolioAlbum,
  type PublicBusinessPost,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

/** What the API's own `PageQueryDto` will accept. */
const PAGE_SIZE = 100;

/** At most five pages, so a misconfigured listing cannot spin a page render. */
export const MAX_POST_SCAN = 5;

function parse<T>(route: string, schema: z.ZodType<T>, payload: unknown): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(`The API answered ${route} with a shape this app does not recognise.`);
  }
  return parsed.data;
}

async function read<T>(route: string, path: string, schema: z.ZodType<T>): Promise<T | null> {
  try {
    const payload = await apiFetch<unknown>({ path, forward: await forwardedFromHeaders() });
    return parse(route, schema, payload);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    // A listing nobody may see is `null`, and so is an identifier the API
    // refuses to parse. A 500 rendered as "no posts" would be a lie.
    if (error.status === 404 || error.status === 400) return null;
    throw error;
  }
}

export interface PostPage {
  readonly items: readonly PublicBusinessPost[];
  readonly total: number;
}

/** A listing's live posts, newest first. `null` when there is no such listing. */
export async function publishedPosts(
  slug: string,
  options: { readonly limit?: number; readonly offset?: number } = {},
): Promise<PostPage | null> {
  const limit = options.limit ?? 20;
  const offset = options.offset ?? 0;
  return read(
    'GET /businesses/:idOrSlug/posts',
    `/businesses/${encodeURIComponent(slug)}/posts?limit=${String(limit)}&offset=${String(offset)}`,
    PublicBusinessPostPageSchema,
  );
}

/**
 * One live post of this listing, or `null`.
 *
 * `null` covers all three of "no such listing", "no such post" and "that post
 * is not live" — which is right for a page: a link to a post that has expired
 * or been taken down should say the post is not there, not that the reader is
 * forbidden.
 */
export async function publishedPost(
  slug: string,
  postId: string,
): Promise<PublicBusinessPost | null> {
  for (let page = 0; page < MAX_POST_SCAN; page += 1) {
    /*
     * Sequential on purpose: each page decides whether there is a next one,
     * and every real listing is answered by the first — `Promise.all` would
     * fetch four pages nobody needs on every post link that is ever opened.
     */
    // oxlint-disable-next-line no-await-in-loop
    const answer = await publishedPosts(slug, { limit: PAGE_SIZE, offset: page * PAGE_SIZE });
    if (answer === null) return null;

    const found = answer.items.find((post) => post.id === postId);
    if (found !== undefined) return found;
    if ((page + 1) * PAGE_SIZE >= answer.total) return null;
  }
  return null;
}

/**
 * A listing's published albums, in its own order.
 *
 * Empty — not `null` — when the owner's plan no longer carries `portfolio`:
 * the API answers `{ items: [] }` and the tab simply does not appear.
 */
export async function publishedPortfolio(slug: string): Promise<readonly PortfolioAlbum[]> {
  const answer = await read(
    'GET /businesses/:idOrSlug/portfolio',
    `/businesses/${encodeURIComponent(slug)}/portfolio`,
    PortfolioAlbumListSchema,
  );
  return answer === null ? [] : answer.items;
}
