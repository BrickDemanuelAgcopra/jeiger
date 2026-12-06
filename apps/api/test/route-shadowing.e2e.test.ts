/**
 * No route may be unreachable because another one was registered first
 * (P82b).
 *
 * ## What this catches, and how it was found
 *
 * Nest matches routes **in declaration order and does not fall through**. Two
 * patterns that differ only in the *name* of a path parameter are the same
 * pattern to the router, so the second one is dead — and it is dead silently,
 * answering 200 with somebody else's projection.
 *
 * P82a shipped `GET /businesses/:businessId/posts` on the dashboard's
 * controller, which is registered *after* `BusinessesController`'s `@Public()`
 * `GET /businesses/:idOrSlug/posts`. Every dashboard read of a listing's posts
 * was therefore answered by the visitor's route: published posts only, none of
 * the review state, and `?status=` refused as "a property that should not
 * exist". The console showed an empty list for a post it had just written and
 * nothing anywhere reported an error. The same was true of the portfolio.
 *
 * It is the P54 rule — "a literal route beside a parameterised one is declared
 * first and a test asserts the order" — one level up: across two controllers
 * rather than two handlers of one. A unit test could not see it, because each
 * controller is correct on its own.
 *
 * ## Why an allow-list rather than a blanket refusal
 *
 * Three pairs predate this test and are **deliberate**: the listing, its hours
 * and its questions are the same data whether an owner or a visitor asks, so
 * the public route winning costs nothing. Each is listed below with the reason,
 * and anything else fails — which is what makes adding a fourth a decision
 * somebody has to write down rather than a silent regression.
 */

import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/bootstrap.js';
import { sweepRoutes, type SweptRoute } from './support/route-sweep.js';

/** Nest's `RequestMethod`: 0 GET, 1 POST, 2 PUT, 3 DELETE, 4 PATCH. */
const METHOD_NAMES = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'ALL', 'OPTIONS', 'HEAD'] as const;

/**
 * The pairs that shadow each other on purpose.
 *
 * Keyed by the method and the *shape* of the path — every `:param` reduced to
 * `:p`, which is precisely what the router compares.
 */
const DELIBERATE: Readonly<Record<string, string>> = {
  'GET businesses/:p':
    'The listing itself. The same projection either way, so the public route ' +
    'winning costs the dashboard nothing — and it admits an editor of a listing ' +
    'that is not live yet (TASK-266).',
  'GET businesses/:p/hours':
    'The schedule. Identical for an owner and a visitor; an editor reads a pending one (TASK-266).',
  'GET groups/:p/questions': 'The membership questions, which carry no answers — the private half.',
};

/**
 * A route as the **router** sees it: the method, and the path with every
 * parameter's name erased.
 *
 * Erasing the name is the whole point — `:businessId` and `:idOrSlug` are two
 * spellings of "one path segment", and a reader comparing the two files would
 * see two different routes where the router sees one.
 */
function shapeOf(route: SweptRoute): string {
  const method = METHOD_NAMES[route.method] ?? String(route.method);
  const path = route.path
    .replaceAll(/:[A-Za-z0-9_]+/gu, ':p')
    .replaceAll(/\/{2,}/gu, '/')
    .replace(/^\//u, '')
    .replace(/\/$/u, '');
  return `${method} ${path}`;
}

describe('the shipped router', () => {
  let app: INestApplication;
  let routes: SweptRoute[];

  beforeAll(async () => {
    app = await createApp();
    routes = sweepRoutes(app);
  }, 120_000);

  afterAll(async () => {
    await app.close();
  });

  it('registers no route a previously registered one already answers', () => {
    const byShape = new Map<string, SweptRoute[]>();
    for (const route of routes) {
      const shape = shapeOf(route);
      byShape.set(shape, [...(byShape.get(shape) ?? []), route]);
    }

    const shadowed = [...byShape.entries()]
      .filter(([shape, group]) => group.length > 1 && DELIBERATE[shape] === undefined)
      .map(
        ([shape, group]) =>
          `${shape} — ${group.map((r) => `${r.controller}.${r.handler}`).join(' then ')}`,
      );

    expect(
      shadowed,
      'these routes are unreachable: an earlier one answers the same method and pattern, ' +
        'and Nest does not fall through. Give one a distinct path, or add it to DELIBERATE ' +
        'with the reason the shadowing is harmless.',
    ).toEqual([]);
  });

  it('serves the tournament browse beside the public tournament page (TASK-244i)', () => {
    // `GET /tournaments` (the browse) shares its path with the organizer's
    // writes and sits beside `GET /tournaments/:tournamentId`; each must be its
    // own pattern, answered by its own handler.
    const owners = (shape: string): string[] =>
      routes.filter((route) => shapeOf(route) === shape).map((route) => route.handler);
    expect(owners('GET tournaments')).toEqual(['browse']);
    expect(owners('GET tournaments/:p')).toEqual(['tournament']);
    expect(owners('GET tournament-rulesets')).toEqual(['list']);
    expect(owners('POST tournaments/:p/invitations/claim')).toEqual(['claim']);
    // TASK-244d: the batch schedule is a literal beside `:matchId`, and the
    // standings sit beside the public draw and entries.
    expect(owners('PUT tournaments/:p/matches/schedule')).toEqual(['scheduleMany']);
    expect(owners('PUT tournaments/:p/matches/:p/schedule')).toEqual(['scheduleOne']);
    expect(owners('GET tournaments/:p/matches/:p')).toEqual(['match']);
    expect(owners('GET tournaments/:p/divisions/:p/standings')).toEqual(['standings']);
    // TASK-246: rosters and shared floors.
    expect(owners('POST tournaments/:p/entries/:p/roster')).toEqual(['addToRoster']);
    expect(owners('POST tournaments/:p/entries/:p/roster/accept')).toEqual(['acceptRoster']);
    expect(owners('DELETE tournaments/:p/entries/:p/roster/:p')).toEqual(['removeFromRoster']);
    expect(owners('PUT tournaments/:p/court-groups')).toEqual(['write']);
    // TASK-247: golf and bowling divisions.
    expect(owners('PUT tournaments/:p/divisions/:p/course')).toEqual(['course']);
    expect(owners('GET tournaments/:p/divisions/:p/leaderboard')).toEqual(['leaderboard']);
    expect(owners('POST tournaments/:p/divisions/:p/rounds/:p/start-list')).toEqual(['startList']);
    expect(owners('GET tournaments/:p/divisions/:p/scorecards')).toEqual(['list']);
    expect(owners('PUT tournaments/:p/divisions/:p/scorecards/:p/rounds/:p')).toEqual(['record']);
    expect(owners('POST tournaments/:p/divisions/:p/stepladder')).toEqual(['seedStepladder']);
    expect(owners('POST tournaments/:p/divisions/:p/stepladder/games')).toEqual(['stepladderGame']);
    // TASK-248: Swiss rounds, offline score replay and circuits.
    expect(owners('GET tournaments/:p/divisions/:p/swiss')).toEqual(['view']);
    expect(owners('POST tournaments/:p/divisions/:p/swiss/rounds')).toEqual(['pair']);
    expect(owners('POST tournaments/:p/offline-scores')).toEqual(['replay']);
    expect(owners('GET tournaments/:p/offline-scores')).toEqual(['list']);
    expect(owners('POST tournaments/:p/offline-scores/:p/resolve')).toEqual(['resolve']);
    expect(owners('POST tournament-circuits')).toEqual(['create']);
    expect(owners('GET tournament-circuits/:p')).toEqual(['view']);
    expect(owners('PUT tournament-circuits/:p')).toEqual(['update']);
    expect(owners('POST tournament-circuits/:p/stops')).toEqual(['addStop']);
    expect(owners('DELETE tournament-circuits/:p/stops/:p')).toEqual(['removeStop']);
    expect(owners('GET me/tournament-circuits')).toEqual(['mine']);
    // TASK-248a: rotating-partner rounds beside the Swiss ones.
    expect(owners('GET tournaments/:p/divisions/:p/rotating')).toEqual(['view']);
    expect(owners('POST tournaments/:p/divisions/:p/rotating/rounds')).toEqual(['generate']);
    // TASK-248b: the league week a circuit stop is played in.
    expect(owners('PUT tournament-circuits/:p/stops/:p/league-week')).toEqual(['setStopWeek']);
    expect(owners('GET tournament-circuits/:p/stops/:p/league-week')).toEqual(['stopWeek']);
    // TASK-245b: a table tennis team tie and its rubbers, beside the match's own routes.
    expect(owners('GET tournaments/:p/matches/:p/tie')).toEqual(['tie']);
    expect(owners('POST tournaments/:p/matches/:p/tie/rubbers')).toEqual(['record']);
    // TASK-248d: rating-body files beside the tournament page, and the JEIGER rating.
    expect(owners('GET tournaments/:p/exports/dupr')).toEqual(['dupr']);
    expect(owners('GET tournaments/:p/exports/usatt')).toEqual(['usatt']);
    expect(owners('GET me/tournament-ratings')).toEqual(['mine']);
    expect(owners('GET tournament-ratings/:p')).toEqual(['ofUser']);
  });

  it('keeps every deliberate pair deliberate', () => {
    // A reason that stops being true is worse than no reason: if one of these
    // pairs is resolved later, the entry has to go with it.
    const shapes = new Set(routes.map(shapeOf));
    for (const shape of Object.keys(DELIBERATE)) {
      expect(shapes.has(shape), `${shape} is no longer registered at all`).toBe(true);
    }
  });
});
