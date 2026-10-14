/**
 * The rate-limit buckets and the decorators that apply them.
 *
 * The decorators are written before the controllers that will use them (P10 and
 * later), so these tests are what keeps them honest in the meantime: each one
 * must produce exactly the metadata a direct `@Throttle({ default: … })` would,
 * and each bucket must be genuinely stricter than the default it replaces.
 *
 * Equivalence is asserted against `@Throttle` itself rather than against
 * hard-coded metadata keys, so an internal rename in `@nestjs/throttler` shows
 * up as a real failure rather than as a test that quietly stops checking.
 */

import { Controller, Get } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { describe, expect, it } from 'vitest';

import {
  AiThrottle,
  AuthThrottle,
  DefaultThrottle,
  GameThrottle,
  InvitationThrottle,
  OtpThrottle,
  THROTTLE_BUCKETS,
  type ThrottleBucket,
} from '../src/security/throttle-buckets.js';
import { GamesController } from '../src/modules/game/games.controller.js';

/** Every metadata key/value a decorator wrote onto `target`. */
function metadataOf(target: object): Record<string, unknown> {
  return Object.fromEntries(
    Reflect.getMetadataKeys(target).map((key: string) => [key, Reflect.getMetadata(key, target)]),
  );
}

/** Requests per millisecond — the only fair way to compare buckets of different windows. */
const rate = (bucket: ThrottleBucket): number => bucket.limit / bucket.ttl;

const STRICT_DECORATORS = [
  ['auth', AuthThrottle],
  ['otp', OtpThrottle],
  ['invitation', InvitationThrottle],
  ['game', GameThrottle],
  ['ai', AiThrottle],
] as const;

describe('throttle buckets', () => {
  it('defines a default plus one bucket per sensitive surface', () => {
    expect(Object.keys(THROTTLE_BUCKETS).toSorted()).toEqual([
      'ai',
      'auth',
      'default',
      'game',
      'invitation',
      'otp',
    ]);
  });

  it('states every bucket as a whole number of requests over a window in milliseconds', () => {
    for (const [name, bucket] of Object.entries(THROTTLE_BUCKETS)) {
      expect(bucket.limit, name).toBeGreaterThan(0);
      expect(Number.isInteger(bucket.limit), name).toBe(true);
      // ttl is milliseconds in @nestjs/throttler v6. A value under a second
      // would mean someone wrote seconds and got a window 1000x too short.
      expect(bucket.ttl, name).toBeGreaterThanOrEqual(1_000);
    }
  });

  it('makes every named bucket stricter than the default it overrides', () => {
    for (const [name] of STRICT_DECORATORS) {
      expect(rate(THROTTLE_BUCKETS[name]), name).toBeLessThan(rate(THROTTLE_BUCKETS.default));
    }
  });

  it('makes OTP the tightest: each request costs money and guesses a six-digit code', () => {
    const others = Object.entries(THROTTLE_BUCKETS)
      .filter(([name]) => name !== 'otp')
      .map(([, bucket]) => rate(bucket));

    expect(Math.min(...others)).toBeGreaterThan(rate(THROTTLE_BUCKETS.otp));
  });

  describe('the surfaces CLAUDE.md names carry their bucket', () => {
    it('puts `/games` on the game bucket (TASK-109a2: it was applied nowhere)', () => {
      @Throttle({ default: { ...THROTTLE_BUCKETS.game } })
      @Controller()
      class Canonical {}

      const own = metadataOf(GamesController);
      for (const [key, value] of Object.entries(metadataOf(Canonical))) {
        if (key.startsWith('THROTTLER')) expect(own[key], key).toEqual(value);
      }
    });
  });

  describe.each(STRICT_DECORATORS)('%s decorator', (name, decorate) => {
    it('writes the same metadata on a controller as @Throttle would', () => {
      @decorate()
      @Controller()
      class Decorated {}

      @Throttle({ default: { ...THROTTLE_BUCKETS[name] } })
      @Controller()
      class Canonical {}

      expect(metadataOf(Decorated)).toEqual(metadataOf(Canonical));
    });

    it('writes the same metadata on a handler as @Throttle would', () => {
      class Decorated {
        @decorate()
        @Get()
        handler(): void {}
      }

      class Canonical {
        @Throttle({ default: { ...THROTTLE_BUCKETS[name] } })
        @Get()
        handler(): void {}
      }

      expect(metadataOf(Decorated.prototype.handler)).toEqual(
        metadataOf(Canonical.prototype.handler),
      );
    });

    it('carries this bucket and not the default', () => {
      @decorate()
      @Controller()
      class Decorated {}

      const values = Object.values(metadataOf(Decorated));
      expect(values).toContain(THROTTLE_BUCKETS[name].limit);
      expect(values).toContain(THROTTLE_BUCKETS[name].ttl);
    });
  });

  /*
   * -------------------------------------------------------------------------
   * P31 · putting one read back on the ordinary bucket
   * -------------------------------------------------------------------------
   */

  describe('DefaultThrottle', () => {
    it('puts a handler back on the ordinary bucket', () => {
      // For a read that happens to live on a controller whose *writes* belong
      // in a tighter one — `GET /me/mfa` is the case that found it.
      class Decorated {
        @DefaultThrottle()
        @Get()
        handler(): void {}
      }

      const values = Object.values(metadataOf(Decorated.prototype.handler));
      expect(values).toContain(THROTTLE_BUCKETS.default.limit);
      expect(values).toContain(THROTTLE_BUCKETS.default.ttl);
    });

    it('is a method decorator only, so it cannot widen a whole controller', () => {
      /*
       * The narrowness is the point: `AuthThrottle` is applied per controller
       * because that is how a credential surface is bounded as a whole, and an
       * escape hatch that could be applied the same way would undo it in one
       * line. This one names a single handler.
       */
      const decorator: MethodDecorator = DefaultThrottle();
      expect(typeof decorator).toBe('function');

      // A `ClassDecorator` takes one argument; a `MethodDecorator` takes three.
      expect(decorator.length).toBe(3);
    });
  });
});
