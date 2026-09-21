/**
 * P84c · the one line the trash-talk bot is allowed to say (`RPS-8`, `AI-1`).
 *
 * Every claim here is a refusal, which is the shape of the feature: a cycle
 * with no line renders exactly as every cycle rendered before P84c, so saying
 * nothing is always a safe answer and saying half a joke to two people is not.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { RPS_BANTER_HARD_MAX, parseRpsBanter } from '../src/index.js';

const answer = (line: string) => JSON.stringify({ line });

describe('parseRpsBanter', () => {
  it('reads the line out of a JSON answer', () => {
    expect(parseRpsBanter(answer('Rock, meet paper.'), 140)).toBe('Rock, meet paper.');
  });

  it('trims it', () => {
    expect(parseRpsBanter(answer('   Scissors again?   '), 140)).toBe('Scissors again?');
  });

  it('reads the JSON out of a completion that also carries prose', () => {
    expect(parseRpsBanter(`Sure! ${answer('Two of three.')}`, 140)).toBe('Two of three.');
  });

  it('refuses prose instead of JSON, and the wrong shape', () => {
    expect(parseRpsBanter('Rock, meet paper.', 140)).toBeNull();
    expect(parseRpsBanter(JSON.stringify({ banter: 'x' }), 140)).toBeNull();
    expect(parseRpsBanter(JSON.stringify({ line: 42 }), 140)).toBeNull();
  });

  it('refuses an empty line', () => {
    expect(parseRpsBanter(answer('   '), 140)).toBeNull();
  });

  it('refuses a line over the deployment’s bound, rather than truncating it', () => {
    expect(parseRpsBanter(answer('x'.repeat(21)), 20)).toBeNull();
    expect(parseRpsBanter(answer('x'.repeat(20)), 20)).toBe('x'.repeat(20));
  });

  it('refuses a line over the hard maximum however high the bound is set', () => {
    // `min(maxLength, RPS_BANTER_HARD_MAX)` — the rule
    // `min(token_limit, ai.max_input_tokens)` states for input size, applied to
    // a string that has to fit above an arena.
    const over = 'x'.repeat(RPS_BANTER_HARD_MAX + 1);
    expect(parseRpsBanter(answer(over), 10_000)).toBeNull();
  });

  it('refuses a line that is more than one line', () => {
    expect(parseRpsBanter(answer('Nice.\nVery nice.'), 140)).toBeNull();
    expect(parseRpsBanter(answer('Nice.\r\nVery nice.'), 140)).toBeNull();
  });

  it('never answers a line longer than either bound, or one carrying a newline', () => {
    fc.assert(
      fc.property(fc.string(), fc.integer({ min: 20, max: 400 }), (line, bound) => {
        const parsed = parseRpsBanter(answer(line), bound);
        if (parsed === null) return true;
        return (
          parsed.length <= Math.min(bound, RPS_BANTER_HARD_MAX) &&
          parsed.length > 0 &&
          !/[\r\n]/u.test(parsed)
        );
      }),
    );
  });
});
