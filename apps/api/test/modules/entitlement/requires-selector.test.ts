/**
 * `@Requires({ anyOf, select })` — the form P23 added (`PLAN-2`, PDD §6).
 *
 * The static form is covered by `requires.test.ts` and by every gated route in
 * the router sweep. What is new here is a route whose capability depends on
 * what is being created, and three properties have to hold or the extension is
 * a hole rather than a feature:
 *
 *  1. **Every key it may choose is validated at decoration time**, exactly as a
 *     single key is. A typo would otherwise produce a route gated by a
 *     capability nobody can hold — which reads as "locked down" and is in fact
 *     "unreachable".
 *  2. **The pipeline runs once, on one key.** The selector chooses; it does not
 *     widen, and it does not add a second resolution.
 *  3. **A selector that answers outside its own `anyOf` is a programming
 *     error**, reported as one. A 403 would tell a user they lack a capability
 *     when the truth is that the route is broken.
 */

import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { deny } from '@jeiger/contracts';

import { Requires } from '../../../src/modules/entitlement/can/requires.decorator.js';
import {
  REQUIRES_KEY,
  RequiresGuard,
  type RequiresSelector,
} from '../../../src/modules/entitlement/can/requires.guard.js';

/**
 * An `ExecutionContext` over one request object.
 *
 * `getClass` answers `contextFor` itself — any constructor will do, because the
 * guard only ever hands it to `Reflector.getAllAndOverride`, which the fake
 * reflector below ignores in favour of the gate it was built with.
 */
function contextFor(request: unknown, handler: object = () => undefined) {
  return {
    getHandler: () => handler,
    getClass: () => contextFor,
    switchToHttp: () => ({ getRequest: () => request }),
  } as never;
}

function guardFor(decision: unknown, gate: unknown) {
  const decide = vi.fn().mockResolvedValue({ decision });
  const reflector = { getAllAndOverride: () => gate } as unknown as Reflector;

  return { guard: new RequiresGuard(reflector, { decide } as never), decide };
}

const MEETUP = 'event.create.meetup';
const DATE = 'event.create.date';

const GATE: RequiresSelector = {
  anyOf: [MEETUP, DATE],
  select: (request) =>
    (request.body as { type?: unknown } | undefined)?.type === 'date' ? DATE : MEETUP,
};

describe('@Requires with a selector', () => {
  describe('at decoration time', () => {
    it('accepts a selector whose keys are all catalogued', () => {
      expect(() => Requires(GATE)).not.toThrow();
    });

    it('refuses a selector naming a key that does not exist', () => {
      // The same loud failure the single-key form gives — at boot, with a stack
      // trace, rather than as a mysterious 403 in staging.
      expect(() =>
        Requires({ anyOf: ['event.create.picnic' as never], select: () => MEETUP }),
      ).toThrow(/not a catalogued feature key/u);
    });

    it('refuses a selector naming nothing', () => {
      expect(() => Requires({ anyOf: [], select: () => MEETUP })).toThrow(
        /at least one feature key/u,
      );
    });

    it('still refuses a bad single key', () => {
      expect(() => Requires('not.a.key' as never)).toThrow(/not a catalogued feature key/u);
    });

    it('writes the whole gate as metadata, so the router sweep sees it', () => {
      class Probe {
        @Requires(GATE)
        create(): void {}
      }

      expect(Reflect.getMetadata(REQUIRES_KEY, Probe.prototype.create)).toBe(GATE);
    });
  });

  describe('at request time', () => {
    it('resolves the key the body asks for', async () => {
      const { guard, decide } = guardFor({ allowed: true }, GATE);

      await guard.canActivate(contextFor({ body: { type: 'date' } }));

      expect(decide.mock.calls[0]?.[1]).toBe(DATE);
    });

    it('resolves the other one for the other body', async () => {
      const { guard, decide } = guardFor({ allowed: true }, GATE);

      await guard.canActivate(contextFor({ body: { type: 'meetup' } }));

      expect(decide.mock.calls[0]?.[1]).toBe(MEETUP);
    });

    it('runs the pipeline once, on one key', async () => {
      // The selector chooses; it does not add a second resolution, and it does
      // not consume twice.
      const { guard, decide } = guardFor({ allowed: true }, GATE);

      await guard.canActivate(contextFor({ body: { type: 'date' } }));

      expect(decide).toHaveBeenCalledOnce();
      expect(decide.mock.calls[0]?.[2]).toEqual({ consume: true });
    });

    it('refuses with the chosen key’s reason, which is the upsell', async () => {
      const { guard } = guardFor(deny('plan', { upgradePath: 'premium' }), GATE);

      await expect(guard.canActivate(contextFor({ body: { type: 'date' } }))).rejects.toMatchObject(
        { response: { reason: 'plan', upgradePath: 'premium' } },
      );
    });

    it('still gates on a plain key when one is declared', async () => {
      const { guard, decide } = guardFor({ allowed: true }, MEETUP);

      await guard.canActivate(contextFor({ body: { type: 'date' } }));

      expect(decide.mock.calls[0]?.[1]).toBe(MEETUP);
    });

    it('lets an ungated route through, as before', async () => {
      const { guard, decide } = guardFor({ allowed: true }, undefined);

      expect(await guard.canActivate(contextFor({}))).toBe(true);
      expect(decide).not.toHaveBeenCalled();
    });

    it('throws rather than refusing when a selector answers outside its own anyOf', async () => {
      /*
       * A bug in the route, reported as one. A 403 would say "you may not",
       * when the truth is that nobody can reach this handler — the failure mode
       * the decoration-time key check already exists to prevent.
       */
      const { guard } = guardFor({ allowed: true }, {
        anyOf: [MEETUP],
        select: () => DATE,
      } satisfies RequiresSelector);

      const failure = guard.canActivate(contextFor({ body: {} }));

      await expect(failure).rejects.toThrow(/is not one of/u);
      await expect(failure).rejects.not.toBeInstanceOf(ForbiddenException);
    });

    it('throws when a selector answers something uncatalogued at all', async () => {
      const { guard } = guardFor({ allowed: true }, {
        anyOf: [MEETUP],
        select: () => 'event.create.picnic',
      } as unknown as RequiresSelector);

      await expect(guard.canActivate(contextFor({ body: {} }))).rejects.toThrow(/is not one of/u);
    });
  });
});
