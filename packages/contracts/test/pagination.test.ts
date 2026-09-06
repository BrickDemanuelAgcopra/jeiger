import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  PageQuerySchema,
  decodeCursor,
  encodeCursor,
  pageOf,
} from '../src/pagination.js';

// The PDD §7.3 masonry cursor, used here as a representative payload.
const MasonryCursorSchema = z
  .object({
    seed: z.string(),
    lastScore: z.number(),
    lastProductId: z.uuid(),
  })
  .strict();

const payload = {
  seed: 'us-west:2026-09-06',
  lastScore: 0.8125,
  lastProductId: '3f1d6f9a-6d6f-4c1e-9f6a-2b0f5c9a1d77',
};

describe('cursor encoding', () => {
  it('round-trips a payload', () => {
    const cursor = encodeCursor(payload);
    expect(decodeCursor(MasonryCursorSchema, cursor)).toEqual(payload);
  });

  it('produces a URL-safe string with no padding', () => {
    // A cursor travels in a query string; `+`, `/` and `=` would need escaping.
    const cursor = encodeCursor({
      seed: 'ÿÿÿ?/+',
      lastScore: 1,
      lastProductId: payload.lastProductId,
    });
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/u);
  });

  it('survives multi-byte characters', () => {
    const value = { seed: 'åß∂-région-東京', lastScore: 0, lastProductId: payload.lastProductId };
    expect(
      decodeCursor(MasonryCursorSchema.extend({ seed: z.string() }), encodeCursor(value)),
    ).toEqual(value);
  });

  it('fails closed on a tampered, malformed or absent cursor', () => {
    // A bad cursor restarts the page; it never becomes a way to smuggle a
    // different seed or score into the query.
    expect(decodeCursor(MasonryCursorSchema, encodeCursor({ seed: 'x' }))).toBeNull();
    expect(decodeCursor(MasonryCursorSchema, 'not-base64url!!')).toBeNull();
    expect(decodeCursor(MasonryCursorSchema, encodeCursor(payload).slice(0, -4))).toBeNull();
    expect(decodeCursor(MasonryCursorSchema, undefined)).toBeNull();
    expect(decodeCursor(MasonryCursorSchema, '')).toBeNull();
  });
});

describe('PageQuerySchema', () => {
  it('defaults the page size', () => {
    expect(PageQuerySchema.parse({}).limit).toBe(DEFAULT_PAGE_SIZE);
  });

  it('coerces the limit from a query string', () => {
    expect(PageQuerySchema.parse({ limit: '25' }).limit).toBe(25);
  });

  it('caps the page size so a client cannot request the whole table', () => {
    expect(PageQuerySchema.safeParse({ limit: MAX_PAGE_SIZE + 1 }).success).toBe(false);
    expect(PageQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
  });

  it('is strict about unknown query parameters', () => {
    expect(PageQuerySchema.safeParse({ offset: 40 }).success).toBe(false);
  });
});

describe('pageOf', () => {
  const ProductPage = pageOf(z.object({ id: z.uuid() }).strict());

  it('requires nextCursor to be present and null on the last page', () => {
    expect(ProductPage.parse({ items: [], nextCursor: null, hasMore: false }).hasMore).toBe(false);
    expect(ProductPage.safeParse({ items: [], hasMore: false }).success).toBe(false);
  });
});
