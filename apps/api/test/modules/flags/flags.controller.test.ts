/**
 * `/flags/evaluate` — the acceptance criterion, twice over.
 *
 * P08: "Public `/flags/evaluate` returning only the caller's resolved booleans
 * (no targeting rules leak)" and "evaluate endpoint never returns
 * `targeting_json`". That is a security property, not a formatting preference:
 * targeting rules name plan ids, group ids and cohort *user ids*, and they
 * describe the shape of features that have not been announced.
 *
 * Asserted two ways: the response's own shape (one key, booleans under it), and
 * a sweep of the serialised body for every rule-shaped name and for the two
 * identifiers the request itself carried — so a field added by a later prompt
 * cannot slip a rule out under a name this file did not anticipate.
 *
 * The second thing under test is `flag-context.ts`'s rule: a caller may state
 * its platform and its device, and nothing else. If country or plan were
 * readable from the query string, anyone could unlock a regionally- or
 * plan-gated feature by asking for it.
 */

import { FLAG_KEYS } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { buildFlagContext } from '../../../src/modules/flags/flag-context.js';
import { FlagsController } from '../../../src/modules/flags/flags.controller.js';
import { FlagsService } from '../../../src/modules/flags/flags.service.js';
import { EvaluateFlagsQueryDto } from '../../../src/modules/flags/dto/flags.dto.js';

const USER = 'c0ffee00-0000-4000-8000-000000000001';
const PLAN = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

/** Records the context it was given so the controller's plumbing is assertable. */
function controllerWith(resolved: Record<string, boolean>): {
  controller: FlagsController;
  contexts: unknown[];
} {
  const contexts: unknown[] = [];
  const service = {
    evaluateAll: async (context: unknown) => {
      contexts.push(context);
      return resolved;
    },
  } as unknown as FlagsService;

  return { controller: new FlagsController(service), contexts };
}

const ALL_OFF = Object.fromEntries(FLAG_KEYS.map((definition) => [definition.key, false]));

describe('evaluate', () => {
  it('answers with every catalogued flag', async () => {
    const { controller } = controllerWith(ALL_OFF);
    const response = await controller.evaluate({}, {});

    expect(Object.keys(response.flags).toSorted()).toEqual(
      FLAG_KEYS.map((definition) => definition.key).toSorted(),
    );
  });

  it('answers with booleans and nothing else', async () => {
    const { controller } = controllerWith({ ...ALL_OFF, masonry_home_v2: true });
    const response = await controller.evaluate({}, {});

    expect(Object.keys(response)).toEqual(['flags']);
    for (const value of Object.values(response.flags)) {
      expect(typeof value).toBe('boolean');
    }
  });

  it('never leaks a targeting rule, a state or a percentage', async () => {
    // The request carries a plan id and a user id, and the flags are resolved
    // from a rule the caller never sees; neither may come back out.
    const { controller } = controllerWith({ ...ALL_OFF, masonry_home_v2: true });
    const response = await controller.evaluate(
      { user: { id: USER, planId: PLAN } },
      { platform: 'ios', device: 'iPhone17,2' },
    );

    const serialised = JSON.stringify(response);
    for (const forbidden of [
      'targeting',
      'targeting_json',
      'rolloutPct',
      'rollout_pct',
      'cohort',
      'countries',
      'state',
      PLAN,
      USER,
    ]) {
      expect(serialised, `"${forbidden}" reached the client`).not.toContain(forbidden);
    }
  });
});

describe('context', () => {
  it('takes the platform and device the client states', async () => {
    const { controller, contexts } = controllerWith(ALL_OFF);
    await controller.evaluate({}, { platform: 'ios', device: 'iPhone17,2' });

    expect(contexts[0]).toEqual({ platform: 'ios', device: 'iPhone17,2' });
  });

  it('takes everything else from the request, not the query string', async () => {
    const { controller, contexts } = controllerWith(ALL_OFF);
    await controller.evaluate(
      {
        user: { id: USER, userType: 'business', planId: PLAN, groupIds: [PLAN] },
        geo: { country: 'US', city: 'Austin' },
      },
      { platform: 'web' },
    );

    expect(contexts[0]).toEqual({
      userId: USER,
      userType: 'business',
      planId: PLAN,
      groupIds: [PLAN],
      country: 'US',
      city: 'Austin',
      platform: 'web',
    });
  });

  it('offers no way to state a targeting dimension', () => {
    // The DTO is the whole client-supplied surface. If a country or a plan
    // appeared here, anyone could unlock a gated feature by asking.
    const dto = new EvaluateFlagsQueryDto();
    dto.platform = 'web';
    dto.device = 'x';
    expect(Object.keys(dto).toSorted()).toEqual(['device', 'platform']);
  });
});

describe('buildFlagContext', () => {
  it('is empty for an anonymous request with no hints', () => {
    // Not `{ userId: undefined, … }`: an absent field means "cannot answer",
    // which is what makes a constrained flag resolve off.
    expect(buildFlagContext({})).toEqual({});
  });

  it('omits a field the request does not carry rather than blanking it', () => {
    expect(buildFlagContext({ user: { id: USER } })).toEqual({ userId: USER });
  });

  it('carries the business category and networks when they are known', () => {
    expect(
      buildFlagContext({ user: { businessCategory: 'restaurants', networkIds: [PLAN] } }),
    ).toEqual({ businessCategory: 'restaurants', networkIds: [PLAN] });
  });
});
