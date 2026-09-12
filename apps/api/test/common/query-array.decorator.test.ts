/**
 * `@QueryArray()` — reading a list out of a query string (`SRCH-1`, `BIZ-3`).
 *
 * A query string has no arrays, and the conventions for pretending it does
 * disagree about the one-element case: `?types=a&types=b` arrives as an array
 * and `?types=a` arrives as a *string*. Every assertion here is a URL somebody
 * will actually send, including the three a hand-typed search URL produces and
 * the empty one a form with nothing selected produces.
 *
 * Exercised through `plainToInstance`, not by calling the transform directly:
 * the bug this decorator exists to prevent is `@Type(() => Number)` running
 * first and seeing one string where the validator wants a list, which only shows
 * up in the real `class-transformer` pipeline.
 */

import { Expose, plainToInstance } from 'class-transformer';
import { describe, expect, it } from 'vitest';

import { QueryArray } from '../../src/common/decorators/query-array.decorator.js';

class Query {
  @Expose()
  @QueryArray()
  types?: string[];

  @Expose()
  @QueryArray((item) => Number(item))
  ratings?: number[];
}

const parse = (plain: Record<string, unknown>): Query => plainToInstance(Query, plain);

describe('@QueryArray', () => {
  it('reads a repeated parameter as a list', () => {
    expect(parse({ types: ['business', 'product'] }).types).toEqual(['business', 'product']);
  });

  it('reads a single value as a one-element list', () => {
    // The case a bare `@IsArray()` rejects, and the most common one there is.
    expect(parse({ types: 'business' }).types).toEqual(['business']);
  });

  it('splits a comma-separated value', () => {
    expect(parse({ types: 'business,product,event' }).types).toEqual([
      'business',
      'product',
      'event',
    ]);
  });

  it('splits every repetition, so the two conventions can be mixed', () => {
    expect(parse({ types: ['business,product', 'event'] }).types).toEqual([
      'business',
      'product',
      'event',
    ]);
  });

  it('trims the spaces a human leaves after a comma', () => {
    expect(parse({ types: 'business, product ,  event' }).types).toEqual([
      'business',
      'product',
      'event',
    ]);
  });

  it('drops empty segments, so `?types=` is no filter rather than one empty name', () => {
    expect(parse({ types: '' }).types).toEqual([]);
    expect(parse({ types: 'business,,product' }).types).toEqual(['business', 'product']);
    expect(parse({ types: ' , ' }).types).toEqual([]);
  });

  it('leaves an absent parameter undefined rather than an empty list', () => {
    // The difference matters downstream: `[]` is "match nothing" to a filter
    // builder, and an absent filter is "do not filter".
    expect(parse({}).types).toBeUndefined();
    expect(parse({ types: null }).types).toBeUndefined();
  });

  it('maps each item when a converter is given', () => {
    expect(parse({ ratings: '4,5' }).ratings).toEqual([4, 5]);
    expect(parse({ ratings: ['3', '4'] }).ratings).toEqual([3, 4]);
    expect(parse({ ratings: '5' }).ratings).toEqual([5]);
  });

  it('passes a non-string entry through untouched, mapped or not', () => {
    // `?ratings[]=4` in some clients, and anything a body parser has already
    // coerced. Splitting or trimming a number would throw.
    expect(parse({ types: [42] }).types).toEqual([42]);
    expect(parse({ ratings: [4, '5'] }).ratings).toEqual([4, 5]);
  });
});
