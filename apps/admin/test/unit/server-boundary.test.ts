/**
 * The server/client boundary, asserted over the source rather than trusted.
 *
 * Three rules, each of which has a failure mode that is hard to spot in review
 * and easy to spot here:
 *
 * 1. **Everything in `lib/server/` imports `server-only`.** That is what makes
 *    a Client Component importing one a *build* failure rather than a token in
 *    a browser bundle.
 * 2. **`ADMIN_IP_ALLOWLIST` is never public.** A `NEXT_PUBLIC_` version of it
 *    would publish the operator's office ranges to every visitor.
 * 3. **Nothing reachable from a Client Component imports one, transitively.**
 *    The direct check misses the way this actually goes wrong — a shared layout
 *    primitive importing a `server-only` module — and the build failure names a
 *    file six links down the chain rather than the import that caused it.
 * 4. **A `'use server'` module exports only async functions.** Every export of
 *    one becomes an RPC endpoint the browser may call, and Next rejects the
 *    whole module's exports if any is not a function — which surfaces as a
 *    missing import in some unrelated file. P31 hit exactly that with a
 *    `const` beside an action.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(import.meta.dirname, '../../src');

function filesUnder(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = resolve(directory, entry);
    if (statSync(path).isDirectory()) return filesUnder(path);
    return /\.tsx?$/u.test(entry) ? [path] : [];
  });
}

const sources = filesUnder(SRC).map((path) => ({
  path,
  relative: path.slice(SRC.length + 1).replaceAll('\\', '/'),
  text: readFileSync(path, 'utf8'),
}));

describe('lib/server', () => {
  const serverModules = sources.filter((file) => file.relative.startsWith('lib/server/'));

  it('has modules to check', () => {
    expect(serverModules.length).toBeGreaterThan(5);
  });

  it.each(serverModules)('$relative imports server-only, first', (file) => {
    expect(file.text.startsWith("import 'server-only';")).toBe(true);
  });

  it('is never imported from a file marked "use client"', () => {
    // The build enforces this too; naming it here makes the failure legible.
    const offenders = sources
      .filter((file) => file.text.trimStart().startsWith("'use client'"))
      .filter((file) =>
        /from '@\/lib\/server\//u.test(file.text.replace(/import type[^;]+;/gu, '')),
      )
      .map((file) => file.relative);

    expect(offenders).toEqual([]);
  });

  it('is never reached *through* another module from a Client Component', () => {
    /*
     * The rule above checks direct imports and misses the way this actually
     * goes wrong. P32 hit it: `components/panel.tsx` imported
     * `readFailureMessage` from `lib/server/read.ts`, and a `'use client'`
     * component imported `TableScroll` from the same file. The build failure
     * named `session.ts` — six modules down the chain — which is not where
     * anybody would look.
     *
     * So the whole import graph is walked from every Client Component, and the
     * failure prints the path. The walk **stops at a `'use server'` module**,
     * which is the boundary the whole Server Action model rests on: importing
     * one from a Client Component imports a reference to an RPC endpoint, not
     * the module — which is why every form in this console can call an action
     * that reads a cookie. The fix is always the same shape: the pure half
     * moves out from behind `server-only`, which is why `lib/read-failure.ts`,
     * `lib/profile-fields.ts`, `lib/entitlement-matrix.ts`,
     * `lib/media-preview.ts`, `lib/notification-catalogue.ts` and
     * `lib/template-variables.ts` exist.
     */
    const byRelative = new Map(sources.map((file) => [file.relative, file]));

    /** `@/x/y` imports, minus the type-only ones, which are erased. */
    function valueImports(text: string): string[] {
      const withoutTypes = text.replaceAll(/import\s+type[^;]+;/gu, '');
      return [...withoutTypes.matchAll(/from\s+'@\/([^']+)'/gu)].map((match) => match[1] ?? '');
    }

    /** A `@/x` specifier resolved to a file in `src`, or undefined. */
    function resolveSpecifier(specifier: string): (typeof sources)[number] | undefined {
      for (const candidate of [
        `${specifier}.ts`,
        `${specifier}.tsx`,
        `${specifier}/index.ts`,
        `${specifier}/index.tsx`,
      ]) {
        const found = byRelative.get(candidate);
        if (found !== undefined) return found;
      }
      return undefined;
    }

    /** The chain from a Client Component to a `lib/server` module, if any. */
    function pathToServer(start: (typeof sources)[number]): string[] | undefined {
      const seen = new Set<string>([start.relative]);
      const queue: string[][] = [[start.relative]];

      while (queue.length > 0) {
        const trail = queue.shift() as string[];
        const current = byRelative.get(trail[trail.length - 1] as string);
        if (current === undefined) continue;

        for (const specifier of valueImports(current.text)) {
          const next = resolveSpecifier(specifier);
          if (next === undefined || seen.has(next.relative)) continue;
          if (next.relative.startsWith('lib/server/')) return [...trail, next.relative];

          seen.add(next.relative);
          // A `'use server'` module is the boundary: what crosses it is a
          // reference to an endpoint, never the module's own imports.
          if (next.text.trimStart().startsWith("'use server'")) continue;
          queue.push([...trail, next.relative]);
        }
      }
      return undefined;
    }

    const offenders = sources
      .filter((file) => file.text.trimStart().startsWith("'use client'"))
      .map((file) => pathToServer(file))
      .filter((trail): trail is string[] => trail !== undefined)
      .map((trail) => trail.join(' → '));

    expect(offenders).toEqual([]);
  });
});

describe('ADMIN_IP_ALLOWLIST', () => {
  it('is never exposed as a NEXT_PUBLIC_ value', () => {
    const offenders = sources
      .filter((file) => file.text.includes('NEXT_PUBLIC_ADMIN_IP_ALLOWLIST'))
      .map((file) => file.relative);

    expect(offenders).toEqual([]);
  });

  it('is read in the proxy alone', () => {
    /*
     * `proxy.ts` reads `process.env` directly rather than through
     * `lib/server/env.ts`, deliberately: it runs before and outside a request
     * scope on every request, and parsing the whole environment there would be
     * work on the app's hottest path. That exception is fine — a second one
     * would not be, because it would be a second place the list could be
     * wrong.
     */
    const readers = sources
      .filter((file) => file.text.includes("'ADMIN_IP_ALLOWLIST'"))
      .map((file) => file.relative);

    expect(readers).toEqual(['proxy.ts']);
  });

  it('never reaches the value the browser is handed', () => {
    const env = sources.find((file) => file.relative === 'lib/server/env.ts');
    const publicEnv = env?.text.slice(env.text.indexOf('export function publicEnv')) ?? '';
    expect(publicEnv).not.toContain('ALLOWLIST');
  });
});

describe("'use server' modules", () => {
  const actions = sources.filter((file) => file.text.trimStart().startsWith("'use server'"));

  it('are the action files, and only those', () => {
    expect(actions.map((file) => file.relative).toSorted()).toEqual(
      [
        // P95 · the campaign review queue's decisions and quality.
        'actions/ad-campaigns.actions.ts',
        // TASK-320 · grant and void an ad credit — permission.ad.manage.
        'actions/ad-credits.actions.ts',
        /*
         * P87e · Advertising ▸ Boosts/Spotlights' two writes: create a
         * promotion package and save one. There is no third — a package is
         * never deleted, because `ad_campaigns.package_id` names a purchase
         * somebody made, and `active: false` is how it stops being sold.
         */
        'actions/advertising.actions.ts',
        'actions/ai.actions.ts',
        /*
         * P91d · the public API's tiers and abuse controls: create, save and
         * move a tier; suspend, reinstate; revoke a key or an OAuth client —
         * each asking permission.api.manage.
         */
        'actions/api-plans.actions.ts',
        // P105d · Bee's questionnaire (permission.catalog.edit) and its invite
        // list and countries (permission.flag.edit).
        'actions/bee.actions.ts',
        // P107e · White-label Brands: the registry, domains, theme, feature set and payout retry.
        'actions/brands.actions.ts',
        'actions/businesses.actions.ts',
        /*
         * P106f · the Certified Partner Program: programs, audits and decisions
         * (permission.services.manage) and a dispute's answer
         * (permission.finance.manage).
         */
        // P106n · networks, email slots and booking decisions — permission.ad.manage.
        'actions/ad-inventory.actions.ts',
        'actions/certified-partners.actions.ts',
        // P106m · datasets and licence decisions — every one permission.finance.manage.
        'actions/data-licensing.actions.ts',
        // P106l · partners, contracts and links — every one permission.finance.manage.
        'actions/partners.actions.ts',
        // P107j · SDK licences: issue, terms, moves and key revocation — permission.api.manage.
        'actions/sdk.actions.ts',
        // P90e · email and push campaigns: the audience count (permission.notification.read)
        // and the send (permission.campaign.send).
        'actions/campaigns.actions.ts',
        // P90c · the CMS consoles: create, save, publish, unpublish, restore,
        // delete — each asking permission.cms.manage.
        'actions/cms.actions.ts',
        // P55 · §40's Groups approval decisions and the cost-share scheme
        // catalogue. The Events, Proposals, Venue Bookings and RSVPs screens
        // add none: their sections' Super Admin columns are rules, which are
        // config rows and flags on their own consoles.
        'actions/community.actions.ts',
        'actions/config.actions.ts',
        // P68 · Subscriptions ▸ Consumables: create, price, on or off sale.
        'actions/consumables.actions.ts',
        'actions/content.actions.ts',
        'actions/dating.actions.ts',
        // P95 · Discovery's reindex/rebuild and featured slots.
        'actions/discovery.actions.ts',
        /*
         * P85e · T&S ▸ Spam/Fraud/Deception's two writes. Kept apart from
         * `trust.actions.ts` on purpose: everything in that file takes an
         * action against somebody, and nothing in this one can — which is the
         * claim `detectors-never-enforce.test.ts` makes on the API side, held
         * here by the file boundary.
         */
        'actions/detections.actions.ts',
        'actions/enterprise-ads.actions.ts',
        // P105d · System ▸ Experiments: create, edit, move, delete a draft.
        'actions/experiments.actions.ts',
        'actions/feed.actions.ts',
        'actions/flags.actions.ts',
        // P64 · the Games console's one write, the leaderboard rebuild.
        'actions/games.actions.ts',
        'actions/gifts.actions.ts',
        // P91d · Integrations: a provider row and its sealed credential, and the
        // platform's webhook endpoints — permission.api.manage.
        'actions/integrations.actions.ts',
        'actions/locations.actions.ts',
        'actions/maintenance.actions.ts',
        /*
         * P92e · Monetization: schedule, end and withdraw a price and create or
         * move a price test (permission.plan.edit); write or deactivate a fee
         * row (permission.finance.manage).
         */
        'actions/monetization.actions.ts',
        // P100g · a Pro Network's decision (permission.enterprise.manage).
        'actions/networks.actions.ts',
        // P101f · suspending and reinstating an organization.
        'actions/organizations.actions.ts',
        'actions/notifications.actions.ts',
        /*
         * P88f · the one Events console that writes: an official event is the
         * community team's own, so its console creates, edits and moves it
         * through its lifecycle (ADR-114). Every other Events screen stays
         * read-only for P55's reason.
         */
        'actions/official-events.actions.ts',
        'actions/page-moderation.actions.ts',
        // TASK-295 · Businesses ▸ Products ▸ Permits: approve or reject a permit.
        'actions/permits.actions.ts',
        'actions/profiles.actions.ts',
        // P83d · Content ▸ Q&A's two removals.
        'actions/qa.actions.ts',
        'actions/roles.actions.ts',
        // P95 · a category's questionnaire.
        'actions/services.actions.ts',
        'actions/session.actions.ts',
        // P77 · Money ▸ Cost-Share Settlements' four decisions.
        'actions/settlements.actions.ts',
        'actions/subscriptions.actions.ts',
        // P92i · System ▸ Support Console's queue: take, return, close a request.
        'actions/support.actions.ts',
        // P88f · Content ▸ Talk's three decisions: remove a thread, a reply; lock.
        'actions/talk.actions.ts',
        'actions/taxonomy.actions.ts',
        /*
         * P244f · Events ▸ Tournament Rulesets (create, edit, publish, retire,
         * version — permission.tournament.rulesets) and a tournament's
         * offline-fee bill waiver (permission.finance.manage).
         */
        'actions/tournaments.actions.ts',
        'actions/trust.actions.ts',
        'actions/users.actions.ts',
        'actions/verification.actions.ts',
        // P102d · the item catalogue (games.manage) and coin packs (plan.edit).
        'actions/virtual-goods.actions.ts',
      ].toSorted(),
    );
  });

  it.each(actions)('$relative exports only async functions', (file) => {
    /*
     * Every export becomes an RPC endpoint. A `const` among them makes Next
     * answer "The module has no exports at all", which surfaces as a missing
     * import somewhere else entirely — a confusing way to learn the rule, and
     * the reason `MAINTENANCE_CONFIRMATION` lives in `lib/maintenance.ts`.
     *
     * Type-only exports are erased and are therefore fine.
     */
    const exports = [...file.text.matchAll(/^export (?!type |interface )(\w+)/gmu)].map(
      ([, keyword]) => keyword,
    );

    expect(exports.length).toBeGreaterThan(0);
    for (const keyword of exports) {
      expect(keyword, `${file.relative} exports a non-function`).toBe('async');
    }
  });

  it('never hands the guard out as an endpoint', () => {
    // `authorise` returns the operator's access token. Marking its module
    // `'use server'` would publish a route that hands a token to anyone asking.
    const guard = sources.find((file) => file.relative === 'actions/guard.ts');
    expect(guard?.text.startsWith("import 'server-only';")).toBe(true);
  });
});
