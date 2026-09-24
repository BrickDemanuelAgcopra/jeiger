/**
 * A `@Public()` route must be readable **without a session** (P86c).
 *
 * ## What this catches, and how it was found
 *
 * `@CurrentUser()` throws `UnauthorizedException` when `request.user` is
 * absent, and a parameter decorator runs *before* the handler. So a route that
 * carries both `@Public()` and `@CurrentUser()` answers **401 to exactly the
 * visitors it promised to serve** — the guard lets them through and the
 * parameter turns them away.
 *
 * P86b shipped one: `GET /events/:eventId/tickets/tiers`, the public ticket
 * price list. Its parameter was annotated `Principal | null`, which is a shape
 * the decorator never produces, and every logged-out visitor got "Authentication
 * is required." where a page of prices should have been.
 *
 * **Nothing caught it.** The unit tests call `TicketCatalogueService` directly,
 * so the decorator never ran; `requires-sweep` asks which capability a route
 * declares; `admin-routes` asks what the Read-only Auditor may reach;
 * `route-shadowing` asks whether two routes fight; and the OpenAPI contract
 * digest records what a decorator *documented*. None of them models "what does
 * a request with no Authorization header get".
 *
 * ## The shape a public route takes instead
 *
 * `@Req() request: RequestWithPrincipal`, read as `request.user?.id ?? null` —
 * `RsvpSettingsController.read`'s arrangement, and `EventsController`'s. The
 * guard still attaches a principal when a valid token happens to be present
 * (`/flags/evaluate` is why), so a public route loses nothing by asking this
 * way.
 *
 * Recognition is by **factory identity**, not by a name or a source string: a
 * sweep matching on either would pass the day somebody renamed the decorator.
 */

import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/bootstrap.js';
import { currentUserFrom } from '../src/modules/identity/current-user.decorator.js';
import { label, sweepRoutes, type SweptRoute } from './support/route-sweep.js';

let app: INestApplication;
let routes: SweptRoute[];

beforeAll(async () => {
  app = await createApp();
  routes = sweepRoutes(app);
}, 120_000);

afterAll(async () => {
  await app?.close();
});

describe('every @Public() route', () => {
  it('is swept at all, so an empty run cannot pass', () => {
    // The same guard `requires-sweep` has: an uninitialised container yields
    // no controllers, and every assertion below would then be about nothing.
    expect(routes.length).toBeGreaterThan(200);
    expect(routes.filter((route) => route.isPublic).length).toBeGreaterThan(10);
  });

  it('never takes @CurrentUser(), which refuses the visitor the route admitted', () => {
    const broken = routes
      .filter((route) => route.isPublic)
      .filter((route) => route.paramFactories.includes(currentUserFrom))
      .map((route) => label(route));

    expect(
      broken,
      'A @Public() route carrying @CurrentUser() answers 401 to every request with no ' +
        'Authorization header: the parameter decorator runs before the handler and throws. ' +
        'Take `@Req() request: RequestWithPrincipal` and read `request.user?.id ?? null` ' +
        'instead (RsvpSettingsController.read).',
    ).toEqual([]);
  });

  it('recognises the decorator by identity, so the sweep is not asserting on nothing', () => {
    /*
     * A mutation check, in the test. If `paramFactories` were empty for every
     * route — a Nest upgrade moving the metadata, a typo in the key — the
     * assertion above would pass for ever while the bug it exists for was
     * shipped again. So: somebody, somewhere, must be using `@CurrentUser()`.
     */
    const users = routes.filter((route) => route.paramFactories.includes(currentUserFrom));
    expect(users.length).toBeGreaterThan(50);
  });
});
