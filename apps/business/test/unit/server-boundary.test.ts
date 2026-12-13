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

describe('the Stripe publishable key', () => {
  /*
   * `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` is public by definition — it appears
   * in the markup Stripe's own script renders. What must never appear anywhere
   * in this app is the *secret* half, which lives in `apiEnvSchema` and is the
   * API's alone. `apps/admin`'s version of this block pins its IP allow-list
   * for the same reason: the one environment value whose leak would matter.
   */
  it('is the only Stripe value this app names', () => {
    const offenders = sources
      .filter((file) => /STRIPE_SECRET|STRIPE_WEBHOOK_SECRET|sk_live|sk_test/u.test(file.text))
      .map((file) => file.relative);

    expect(offenders).toEqual([]);
  });

  it('is read through lib/server/env.ts, not off process.env at a component', () => {
    const offenders = sources
      .filter((file) => file.relative !== 'lib/server/env.ts' && file.relative !== 'proxy.ts')
      .filter((file) => file.text.includes('NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY'))
      .map((file) => file.relative);

    // `proxy.ts` reads it directly and says why: it runs outside a request
    // scope on every request, and parsing the whole schema there would be a
    // cost on the app's hottest path.
    expect(offenders).toEqual([]);
  });
});

describe("'use server' modules", () => {
  const actions = sources.filter((file) => file.text.trimStart().startsWith("'use server'"));

  it('are the action files, and only those', () => {
    /*
     * Every export of a `'use server'` module becomes a callable endpoint, so
     * the set of such modules is a security surface rather than a file layout.
     * Pinning it here means adding one is a deliberate edit to this list — and
     * catches the accident this test was written for: a helper that drifts into
     * an actions file and becomes reachable from any origin with a POST.
     */
    expect(actions.map((file) => file.relative).toSorted()).toEqual(
      [
        'actions/ads.actions.ts',
        // TASK-106q · network reach and email placements, all on marketing.
        'actions/ads-placements.actions.ts',
        // TASK-106p · apply on billing, links on marketing (q1114).
        'actions/affiliate.actions.ts',
        'actions/billing.actions.ts',
        // TASK-107f · a brand's domains, theme and feature set, all on permission.brand.manage.
        'actions/brands.actions.ts',
        // P88d's: `authoriseGroup` at `permission.group.broadcast`.
        'actions/broadcast.actions.ts',
        'actions/business-page.actions.ts',
        'actions/certified.actions.ts',
        'actions/co-branding.actions.ts',
        'actions/counter-code.actions.ts',
        // TASK-106r · requesting, accepting, withdrawing and a release, all on billing (q1121).
        'actions/data-licensing.actions.ts',
        'actions/developer.actions.ts',
        // TASK-103d · a group's dues: plan, retire, waive, refund, and the organizer's own payouts.
        'actions/dues.actions.ts',
        // P97c's floor: seat, clear, course, table acts, setting aside, and the setup.
        'actions/floor.actions.ts',
        'actions/gift.actions.ts',
        // P97d · the Guest Manager's back office: guestbook, texts, to-go, settings, shift copy.
        'actions/guest-manager.actions.ts',
        'actions/group-branding.actions.ts',
        'actions/group.actions.ts',
        'actions/hours.actions.ts',
        'actions/inbox.actions.ts',
        /*
         * P81b's four. `kiosk-device.actions.ts` is the one worth pausing on:
         * it is the only module here that does **not** call `authorise`,
         * because a kiosk is a device with no account to hold a permission at.
         * Its credential is the device token and `KioskGuard` is the whole of
         * the API-side authentication — but it still checks CSRF and
         * same-origin, since the token rides in a cookie the browser would
         * attach to a cross-site POST.
         */
        'actions/kiosk-device.actions.ts',
        'actions/kiosk.actions.ts',
        'actions/listing.actions.ts',
        'actions/media.actions.ts',
        // P98b · the menu manager: menus, sections, dishes, Menu Vision drafts, ordering links.
        'actions/menu.actions.ts',
        // P100f · the Pro Network console and the group console's answers to a network.
        'actions/network.actions.ts',
        // P101e · the organization console, and a listing leaving its organization.
        'actions/organization-ads.actions.ts',
        'actions/organization.actions.ts',
        // TASK-295 · seller permits (business.edit) and product certifications (product.manage).
        'actions/permit.actions.ts',
        'actions/product.actions.ts',
        /*
         * P83d's. The second module here that does not call `authorise`, and
         * for the opposite reason to the kiosk's: every Q&A route carries no
         * permission at all, so the guard is `authoriseAccount` — same origin,
         * CSRF, a session — and claiming a permission the API does not ask
         * would refuse staff who demonstrably may answer.
         */
        'actions/qa.actions.ts',
        'actions/quotes.actions.ts',
        'actions/receptionist.actions.ts',
        'actions/reservation.actions.ts',
        'actions/review.actions.ts',
        // TASK-107k · keys on permission.developer.manage (q1189), bills on billing (ADR-173).
        'actions/sdk.actions.ts',
        'actions/session.actions.ts',
        'actions/settings.actions.ts',
        // TASK-198 · create a business account on /signup; public, no session (q1305).
        'actions/sign-up.actions.ts',
        // P100k · a group's and a Pro Network's saved segments.
        'actions/segment.actions.ts',
        // P100i · a group's and a Pro Network's sponsors, moved out of group-branding.
        'actions/sponsor.actions.ts',
        'actions/submission.actions.ts',
        'actions/team.actions.ts',
        // TASK-247c · a course answers a tournament's request to keep a round (q1417).
        'actions/tournament-hold.actions.ts',
        'actions/venue-booking.actions.ts',
        'actions/venue.actions.ts',
        'actions/verification.actions.ts',
        'actions/waitlist.actions.ts',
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
