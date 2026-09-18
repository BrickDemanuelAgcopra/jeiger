/**
 * The GIF provider (`SOC-2`; feature map §19 "GIF provider", §39 "GIF
 * provider"; P71 · TASK-071, ADR-079).
 *
 * One narrow port with a `none` answer, the `verification.id_provider` shape:
 * `messaging.gif_provider` chooses, the key is an environment value
 * (`GIPHY_API_KEY`), and a provider whose key is not deployed resolves
 * **unavailable rather than broken**.
 *
 * ## Why the server talks to GIPHY, and never the client
 *
 * - The key stays server-side; a key in a mobile binary is a published key.
 * - The person's IP address and search terms reach JEIGER, not a third
 *   party that would otherwise learn who searches for what, from where.
 * - A GIF message is **re-resolved by id** when it is sent (`byId`), so the
 *   URL a recipient loads is one the provider answered for that id at the
 *   configured rating — a client cannot put an arbitrary URL in a bubble.
 *
 * ## The GIPHY contract, as verified (developers.giphy.com, 2026-09-18)
 *
 * `GET https://api.giphy.com/v1/gifs/search` (`api_key`, `q` ≤ 50 chars,
 * `limit`, `offset`, `rating` ∈ g/pg/pg-13/r, `lang`) → `{ data: GIF[] }`;
 * `GET https://api.giphy.com/v1/gifs/{gif_id}` (`api_key`, `rating`) →
 * `{ data: GIF }`. A GIF carries `id`, `title`, `rating` and `images`, whose
 * renditions (`fixed_height`, `fixed_height_still`, `original`, …) carry
 * `url`, `mp4`, `webp` and **string** `width`/`height`. Parsed non-strictly —
 * a vendor adds fields — and only what a bubble needs is kept.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { GIF_RATINGS, type Gif, type GifProvider, type GifRating } from '@jeiger/contracts';
import { z } from 'zod';

import { EnvService } from '../../../../env/env.service.js';

/** A provider round trip is part of a user's request; it is bounded like one. */
export const GIF_PROVIDER_TIMEOUT_MS = 4_000;
/** GIPHY's documented ceiling on `q`. */
export const GIF_QUERY_MAX_LENGTH = 50;

export class GifUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GifUnavailableError';
  }
}

export interface GifLookup {
  readonly rating: GifRating;
  readonly lang?: string | undefined;
}

export interface GifAdapter {
  readonly name: Exclude<GifProvider, 'none'>;
  configured(): boolean;
  search(query: string, limit: number, lookup: GifLookup): Promise<Gif[]>;
  /** `null` when the provider has no such GIF, or none within the rating. */
  byId(id: string, lookup: GifLookup): Promise<Gif | null>;
}

/** A test's `fetch`; production uses the global one. */
export const GIF_FETCH = Symbol.for('jeiger:social:gif-fetch');

/** `fetch`'s shape, narrowed to what the adapter calls — a test supplies one. */
export type GifFetch = (
  url: string,
  init: { readonly signal: AbortSignal; readonly headers: Record<string, string> },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const RenditionSchema = z.looseObject({
  url: z.string().optional(),
  mp4: z.string().optional(),
  webp: z.string().optional(),
  width: z.union([z.string(), z.number()]).optional(),
  height: z.union([z.string(), z.number()]).optional(),
});

const GiphyGifSchema = z.looseObject({
  id: z.string(),
  title: z.string().optional(),
  rating: z.string().optional(),
  images: z.looseObject({
    fixed_height: RenditionSchema.optional(),
    fixed_height_still: RenditionSchema.optional(),
    original: RenditionSchema.optional(),
  }),
});

@Injectable()
export class GiphyAdapter implements GifAdapter {
  readonly name = 'giphy' as const;
  private readonly logger = new Logger(GiphyAdapter.name);
  private readonly fetcher: GifFetch;

  constructor(
    private readonly env: EnvService,
    @Optional() @Inject(GIF_FETCH) fetcher?: GifFetch,
  ) {
    this.fetcher = fetcher ?? (globalThis.fetch as unknown as GifFetch);
  }

  configured(): boolean {
    return this.key() !== undefined;
  }

  async search(query: string, limit: number, lookup: GifLookup): Promise<Gif[]> {
    const params = new URLSearchParams({
      q: query.slice(0, GIF_QUERY_MAX_LENGTH),
      limit: String(limit),
      rating: lookup.rating,
      ...(lookup.lang === undefined ? {} : { lang: lookup.lang }),
    });
    const body = await this.get(`https://api.giphy.com/v1/gifs/search?${params.toString()}`);
    const data = z.object({ data: z.array(z.unknown()) }).safeParse(body);
    if (!data.success)
      throw new GifUnavailableError('The GIF provider answered an unreadable page.');
    return data.data.data
      .map((item) => toGif(item, lookup.rating))
      .filter((gif): gif is Gif => gif !== null);
  }

  async byId(id: string, lookup: GifLookup): Promise<Gif | null> {
    const params = new URLSearchParams({ rating: lookup.rating });
    const body = await this.get(
      `https://api.giphy.com/v1/gifs/${encodeURIComponent(id)}?${params.toString()}`,
      { notFoundIsNull: true },
    );
    if (body === null) return null;
    const data = z.object({ data: z.unknown() }).safeParse(body);
    if (!data.success) return null;
    const gif = toGif(data.data.data, lookup.rating);
    return gif !== null && gif.id === id ? gif : null;
  }

  /**
   * The key travels as `api_key` in the query string, which is how GIPHY
   * documents it. It is added here, last, and the URL is never logged.
   */
  private async get(
    url: string,
    options: { readonly notFoundIsNull?: boolean } = {},
  ): Promise<unknown> {
    const key = this.key();
    if (key === undefined) throw new GifUnavailableError('The GIF provider is not configured.');
    const withKey = `${url}&api_key=${encodeURIComponent(key)}`;
    let response: Awaited<ReturnType<GifFetch>>;
    try {
      response = await this.fetcher(withKey, {
        signal: AbortSignal.timeout(GIF_PROVIDER_TIMEOUT_MS),
        headers: { accept: 'application/json' },
      });
    } catch (error) {
      this.logger.warn(`GIPHY unreachable: ${error instanceof Error ? error.name : 'unknown'}`);
      throw new GifUnavailableError('The GIF provider did not answer.');
    }
    if (options.notFoundIsNull === true && (response.status === 404 || response.status === 400)) {
      return null;
    }
    if (!response.ok) {
      this.logger.warn(`GIPHY answered ${String(response.status)}`);
      throw new GifUnavailableError('The GIF provider refused the request.');
    }
    return response.json();
  }

  private key(): string | undefined {
    return this.env.optional('GIPHY_API_KEY') || undefined;
  }
}

/**
 * One GIPHY object as a JEIGER `Gif`, or `null` when it lacks an https
 * animated rendition or carries a rating above the one asked for (the
 * provider filters by rating already; this is the second check, because the
 * rating is a safety rule and a vendor bug must not relax it).
 */
export function toGif(raw: unknown, maxRating: GifRating): Gif | null {
  const parsed = GiphyGifSchema.safeParse(raw);
  if (!parsed.success) return null;
  const item = parsed.data;
  if (!/^[A-Za-z0-9_-]{1,64}$/u.test(item.id)) return null;
  if (item.rating !== undefined && !ratingWithin(item.rating, maxRating)) return null;

  const animated = item.images.fixed_height ?? item.images.original;
  const url = https(animated?.webp) ?? https(animated?.url);
  const width = dimension(animated?.width);
  const height = dimension(animated?.height);
  if (url === null || width === null || height === null) return null;

  return {
    provider: 'giphy',
    id: item.id,
    title: (item.title ?? '').slice(0, 300),
    url,
    mp4Url: https(animated?.mp4),
    stillUrl: https(item.images.fixed_height_still?.url),
    width,
    height,
  };
}

/** Whether a GIF's rating is at or below the ceiling. An unknown rating is not. */
export function ratingWithin(rating: string, ceiling: GifRating): boolean {
  const order: readonly string[] = GIF_RATINGS;
  const at = order.indexOf(rating.toLowerCase());
  return at !== -1 && at <= order.indexOf(ceiling);
}

function https(value: string | undefined): string | null {
  if (value === undefined || value.length === 0) return null;
  try {
    return new URL(value).protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

function dimension(value: string | number | undefined): number | null {
  const n = typeof value === 'number' ? value : Number.parseInt(value ?? '', 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}
