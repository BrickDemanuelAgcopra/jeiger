/**
 * WCAG 2.1 AA over the console (CLAUDE.md, Frontend).
 *
 * ## Why this matters more here than on a consumer page
 *
 * This is a tool people work in all day: dense tables, long forms, and
 * keyboard navigation as the primary mode. A lost focus ring on a form that can
 * ban an account is a genuine hazard rather than an inconvenience.
 *
 * ## axe is a floor, not a ceiling
 *
 * Automated tooling catches roughly a third of real accessibility problems.
 * The things it cannot check are asserted by hand below: exactly one `<h1>` per
 * screen, a skip link that points at something, and a sidebar that is a real
 * landmark with a real current-page marker.
 *
 * ## `color-contrast` is its own test, and it asserts
 *
 * P28 measured the light theme's `brand` and `link` at 4.15:1 and 3.98:1
 * (`ember-600`); the owner's darker orange closed that (ADR-012 §6). The
 * console is dark only now (TASK-117t) with solid surfaces (TASK-117u4), and
 * its last miss was the dark `foreground-subtle` at 3.91:1 on `surface`, which
 * TASK-117v's token change (regolith-700, shared with `muted`) closed. So the
 * test that was `test.fail()` until then asserts: no contrast violation, and
 * nothing axe leaves unmeasured except a label over a kit button's glass rim.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  databaseIsLocal,
  relaxInternalMfa,
  restoreInternalMfa,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

/* oxlint-disable no-await-in-loop -- each iteration navigates the *same* page
   object, so the awaits are sequential by necessity: `Promise.all` would race
   several `goto` calls against one browser tab. */

const PREFIX = 'p31a11y';

/** WCAG 2.1 A and AA. Not `best-practice` — those are opinions, not the standard. */
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/** See the header. Exactly one rule, named, with the reason. */
const TRACKED_SEPARATELY = ['color-contrast'];

/** Every screen this task builds, plus one placeholder and one 404. */
const PAGES = [
  ['/', 'dashboard'],
  ['/users', 'users'],
  ['/users/consumers', 'a user cohort'],
  ['/system', 'system'],
  ['/system/feature-flags', 'feature flags'],
  ['/system/global-settings', 'global settings'],
  ['/system/roles-permissions', 'roles and permissions'],
  ['/system/support-console', 'support console'],
  ['/system/audit-logs', 'audit logs'],
  ['/system/security', 'security'],
  ['/system/cron', 'cron'],
  ['/system/health', 'health'],
  ['/system/maintenance', 'maintenance'],
  ['/system/experiments', 'the experiment manager'],
  // P105d took Experiments; a Phase-5 node is the placeholder this list samples.
  ['/monetization/white-label-brands', 'a planned section'],

  /*
   * P32's nine sections. One screen per §40 node rather than a sample: the
   * failures axe catches here are per-screen (an unlabelled control, a table
   * with no caption, a heading level skipped), and a sweep over half of them
   * would let the other half regress silently.
   */
  ['/profiles', 'profiles'],
  ['/profiles/field-catalog', 'the profile field catalogue'],
  ['/profiles/interests-topics', 'the topic taxonomy'],
  ['/profiles/prompts-opening-moves', 'the prompt catalogues'],
  ['/profiles/media', 'profile media'],
  ['/locations', 'locations'],
  ['/locations/countries', 'countries'],
  ['/locations/cities', 'cities'],
  ['/locations/service-areas', 'service areas'],
  ['/businesses', 'businesses'],
  ['/businesses/all-pending-claimed', 'the listings'],
  ['/businesses/verification-licenses', 'the verification queue'],
  ['/businesses/duplicates-edits', 'the submission queue'],
  ['/businesses/categories-services-amenities-attributes', 'the business taxonomy'],
  ['/businesses/venues', 'venues'],
  ['/businesses/products', 'the product queue'],
  ['/home-feed', 'the home feed'],
  ['/home-feed/masonry-rules', 'the masonry rules'],
  ['/home-feed/featured-products', 'featured products'],
  ['/home-feed/card-actions-likes-wishlists-ratings-gifts', 'card actions'],
  ['/content', 'content'],
  ['/content/reviews', 'the review queue'],
  ['/content/photos-videos', 'the media queue'],
  ['/content/collections-wishlists', 'editorial collections'],
  // P82b · §25 rows 2 and 5. The sponsor queue sits under a section `NET-1`
  // has yet to build, which is why it is here rather than beside a sibling.
  ['/content/business-posts', 'the business post queue'],
  ['/enterprise-networks/sponsors', 'the sponsor approval queue'],
  // P100g · `NET-1`: the network queue (tabs, a table, two explained panels,
  // the config editor) and the segment console (two tables, a filter nav).
  ['/enterprise-networks/pro-networks', 'the Pro Network queue'],
  ['/enterprise-networks/segments', 'the saved segments'],
  // P85e: the survey rules (a definition list, a table, the config editor)
  // and the recognitions list (two tables, one of them keyed on a query).
  ['/restaurants/surveys', 'the guest-survey rules'],
  ['/users/elite-recognitions', 'the recognitions catalogue'],
  ['/users/elite-recognitions?badge=elite_gold', 'the holders of one recognition'],
  ['/subscriptions', 'subscriptions'],
  ['/subscriptions/plans', 'the plan builder'],
  ['/subscriptions/entitlements', 'the entitlement matrix'],
  ['/subscriptions/quotas', 'quotas'],
  ['/subscriptions/pricing-geo', 'pricing and geo'],
  ['/subscriptions/trials-coupons', 'trials and coupons'],
  ['/subscriptions/history', 'the subscription history'],
  ['/trust-safety', 'trust and safety'],
  ['/trust-safety/reports', 'reports'],
  ['/trust-safety/moderation-queue', 'the moderation queue'],
  ['/trust-safety/appeals', 'appeals'],
  ['/trust-safety/rules', 'the trust rules'],
  ['/trust-safety/history', 'the moderation history'],
  /*
   * P85e: the detection console. Two tables, a filter nav of links, and —
   * for an operator holding `permission.case.manage` — per-row button pairs
   * and a JSON textarea with its own label and error region.
   */
  ['/trust-safety/spam-fraud-deception', 'the automated detections'],
  ['/trust-safety/spam-fraud-deception?detector=deception&filed=false', 'the filtered detections'],
  // P74: the person-verification queue (tabs, a table of badges, a rules panel).
  ['/trust-safety/verification', 'the person-verification queue'],
  ['/trust-safety/verification?queue=underage', 'the under-age escalations'],
  /*
   * P74's Dating section: definition lists of resolved facts, read-only flag
   * tables, the shared config editor, and on Travel a select plus per-row
   * button pairs and the catalogue editor.
   */
  ['/dating', 'dating'],
  ['/dating/people-feed', 'the People Feed rules'],
  ['/dating/discover', 'the Discover rules'],
  ['/dating/matching-rules', 'the matching rules and chat safety'],
  ['/dating/liked-you', 'the Liked You rules'],
  ['/dating/notes-superswipes-spotlights', 'the paid signals'],
  ['/dating/travel-snooze-incognito', 'Travel, Snooze and Incognito'],
  ['/dating/share-date', 'the Share Date manager'],
  ['/dating/bee-experiments', 'the Bee console'],
  ['/dating/bee-experiments/questions', 'the Bee questionnaire'],
  /*
   * P55's three community sections. Every §40 node it builds, for the reason
   * above: axe's failures are per screen, and these add four shapes P32's
   * sweep did not have — a checkbox inside a repeated editor row, a definition
   * list of facts, a table whose cells hold badges, and three forms on one page.
   */
  ['/groups', 'groups'],
  ['/groups/all', 'all groups'],
  ['/groups/pending-approval', 'the group approval queue'],
  ['/groups/private', 'private groups'],
  ['/groups/roles', 'the organizer ladder'],
  ['/groups/discussions', 'the discussion rules'],
  ['/groups/group-reviews', 'group reviews'],
  ['/events', 'events and the event-type rules'],
  ['/events/all', 'all events'],
  ['/events/meetup-events', 'Meetup Events'],
  ['/events/date-events', 'Date Events'],
  ['/events/community-elite', 'community and Elite events'],
  ['/events/online-hybrid-recurring', 'online, hybrid and recurring events'],
  ['/events/cost-share-proposals', 'cost-share proposals and the scheme editor'],
  ['/events/venue-bookings', 'venue bookings'],
  /*
   * P64's Games section: a heartbeat sentence, four tables and the one
   * `rps.` settings editor. Every screen renders with no seeded game — an
   * empty table is a sentence, never a dash.
   */
  ['/games', 'games'],
  ['/games/rps-rooms', 'RPS rooms'],
  ['/games/rules', 'the RPS rules'],
  ['/games/results-forfeits', 'results and forfeits'],
  ['/games/leaderboards', 'leaderboards'],
  ['/games/cheat-reports', 'cheat reports'],
  ['/events/paid', 'a planned Events child'],
  ['/rsvps-attendance', 'RSVPs and attendance'],
  ['/rsvps-attendance/rsvps', 'RSVPs'],

  ['/notifications', 'notifications'],
  ['/notifications/templates', 'the template list'],
  ['/notifications/email', 'the email channel'],
  ['/notifications/sms', 'the SMS channel'],
  ['/notifications/push', 'the push channel'],
  ['/notifications/inbox', 'the inbox channel'],
  ['/notifications/triggers', 'the trigger catalogue'],
  /*
   * P90c · the CMS section and Campaigns: status-filter navs of links,
   * tables of badges, the "new" form's selects, a planned panel, and on
   * Localization a coverage table. The editor itself is swept by
   * `cms.spec.ts`, which has a document to open.
   */
  ['/cms', 'the CMS'],
  ['/cms/homepage', 'the homepage bands'],
  ['/cms/landing-pages', 'the landing pages'],
  ['/cms/featured-content', 'the featured-content bands'],
  ['/cms/help-faq', 'the help and FAQ pages'],
  ['/cms/help-faq/new', 'the new-page form'],
  ['/cms/legal', 'the legal documents and their acceptances'],
  ['/cms/navigation', 'the menus'],
  ['/cms/seo', 'the SEO entries'],
  ['/cms/localization', 'the language coverage'],
  ['/notifications/campaigns', 'the in-app announcements and email/push campaigns'],
  ['/notifications/campaigns/email-push', 'every email and push campaign'],
  ['/notifications/campaigns/email-push/new', 'the email and push composer'],
  /*
   * P95 · the Phase 4 consoles. `/restaurants/kiosks` stopped being the planned
   * example when P95 built it; Social ▸ Calls (TASK-104) is the one now.
   */
  ['/social/calls', 'a planned sub-section'],
  ['/social/messages', 'the messaging rules and message cases'],
  ['/social/blocks', 'the block and report rules'],
  ['/content/comments', 'the comment and discussion cases'],
  ['/discovery/search', 'the search engine settings and reindex'],
  ['/discovery/ranking', 'the ranking weights'],
  ['/discovery/trending', 'the query analytics'],
  ['/discovery/featured', 'the editorial featured slots'],
  ['/services-marketplace/projects', 'every service project'],
  ['/services-marketplace/quotes', 'the quotes by state'],
  ['/services-marketplace/matching', 'the lead-distribution rules'],
  ['/services-marketplace/guarantees', 'the guarantee rules and a business lookup'],
  ['/services-marketplace/projects/questionnaires', 'the category questionnaires'],
  ['/restaurants/reservations', 'every reservation'],
  ['/restaurants/waitlists', 'every waitlist party'],
  ['/restaurants/kiosks', 'the registered kiosks'],
  ['/restaurants/guest-manager', 'the Guest Manager rules'],
  ['/restaurants/tables-floor-plans', 'the floor rules'],
  ['/restaurants/menus-ordering', 'the menu and ordering rules'],
  ['/advertising/advertisers', 'the advertisers'],
  ['/advertising/campaigns', 'the campaign review queue'],
  ['/advertising/placements', 'the ad placements'],
  ['/monetization/ad-auction-cpc', 'the ad auction rules'],
  // P102d · the coin economy (the item catalogue is the /games landing's panel, above).
  ['/monetization/virtual-goods', 'the coin economy and its legal checklist'],
  ['/money/transactions', 'the ledger'],
  ['/money/tickets-dues-donations', 'ticket, dues and donation payments'],
  ['/money/revenue', 'revenue, MRR and store parity'],
] as const;

let admin: StaffAccount | undefined;
/** One sign-in per file — see `support/console.ts`. */
let session: readonly import('@playwright/test').Cookie[] = [];

test.beforeAll(async ({ browser }) => {
  /*
   * Registration and sign-in each cost an Argon2id hash, which is deliberately
   * expensive — the security control, not a slow implementation. Two of them
   * plus a first console render is comfortably past Playwright's 30-second
   * default for a hook, and a timeout here reads as "the console is broken"
   * rather than "the hash took eight seconds".
   */
  test.setTimeout(180_000);

  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  session = await sessionCookies(browser, admin);
});

test.afterAll(async () => {
  if (admin === undefined) return;
  await restoreInternalMfa();
  await cleanUpAccounts(PREFIX);
});

/*
 * The `h1` sweep below walks {@link PAGES}, so its budget is **derived from its
 * length** rather than written as a number. (The axe sweep is one test per
 * screen since TASK-132, each with {@link AXE_MS_PER_SCREEN}.)
 *
 * P85e added five screens and both tests began timing out in `page.goto` — at
 * ninety-five pages the `h1` sweep fitted inside Playwright's thirty-second
 * default and at a hundred it did not, which reads as "the console hangs"
 * rather than as "the list got longer". A constant here is a tripwire for
 * whoever adds the next page, and they will be debugging the wrong thing.
 *
 * The per-page figures are deliberately generous: this runs against a
 * standalone build talking to a live API, and a slow answer should fail the
 * assertion it is about rather than the sweep it is inside. At 1.5 s a page the
 * 144-page `h1` sweep took 2.1 min on one CI box and ran out at 3.6 min on a
 * slower one, three attempts running (run 41329667047), so it is 2.5 s.
 */
const NAVIGATION_MS_PER_PAGE = 2_500;

/**
 * One screen's navigation plus a full axe analysis, in its own test (TASK-132).
 * `/system/global-settings` is the heaviest: ~19 s of analysis in CI's WebKit,
 * where every other screen takes under a second.
 */
const AXE_MS_PER_SCREEN = 90_000;

/** A navigation and one assertion, per page. */
function navigationBudget(): number {
  return Math.max(60_000, PAGES.length * NAVIGATION_MS_PER_PAGE);
}

test.describe('signed out', () => {
  test('the sign-in page has no axe violations', async ({ page }) => {
    await page.goto('/login', { waitUntil: 'networkidle' });

    const { violations } = await new AxeBuilder({ page })
      .withTags(TAGS)
      .disableRules(TRACKED_SEPARATELY)
      .analyze();

    expect(violations, describe(violations)).toEqual([]);
  });
});

test.describe('signed in', () => {
  test.beforeEach(() => {
    test.skip(admin === undefined, STACK_REQUIRED);
  });

  /*
   * One test per screen, each with its own budget (TASK-132, prod operator
   * 2026-10-22). As one walk, a single stuck screen spent the whole 576 s
   * budget of all 144 and reported only "test timeout", with no screen named.
   *
   * The stuck screen was `/system/global-settings` in WebKit, on #126 and on
   * #129 alike, in every try: axe's `runPartial` takes ~19 s there (0.1–0.3 s
   * everywhere else), then the blank page axe opens to finish the run never
   * answers its first `evaluate`. `setLegacyMode()` is what @axe-core/playwright
   * offers for "an environment where opening a blank page causes issues": it
   * runs the analysis in the page itself. The console is same-origin with no
   * cross-origin frames, so legacy mode tests everything the default does.
   * WebKit only — Chromium never hung, and keeps the default path.
   */
  test.describe('every console screen has no axe violations', () => {
    for (const [route, name] of PAGES) {
      test(`${name} (${route})`, async ({ page, browserName }) => {
        test.setTimeout(AXE_MS_PER_SCREEN);
        await useSession(page, session);
        await page.goto(route, { waitUntil: 'networkidle' });

        const { violations } = await new AxeBuilder({ page })
          .withTags(TAGS)
          .disableRules(TRACKED_SEPARATELY)
          .setLegacyMode(browserName === 'webkit')
          .analyze();

        expect(violations, `${name} (${route})\n${describe(violations)}`).toEqual([]);
      });
    }
  });

  /*
   * Global Settings draws a row's forms only when its "Edit" disclosure is
   * opened (TASK-161), so the per-screen sweep above sees the closed rows and
   * no form. This is the same analysis with one row opened — by keyboard, so
   * the opener is held to being reachable and operable without a pointer.
   */
  test('global settings with a row opened has no axe violations', async ({ page, browserName }) => {
    test.setTimeout(AXE_MS_PER_SCREEN);
    await useSession(page, session);
    await page.goto('/system/global-settings', { waitUntil: 'networkidle' });

    const row = page
      .locator('article')
      .filter({ has: page.getByRole('heading', { name: 'rps.best_of', exact: true }) });
    const opener = row.getByRole('button', { name: 'Edit rps.best_of', exact: true });
    await expect(opener).toHaveAttribute('aria-expanded', 'false');
    await opener.focus();
    await page.keyboard.press('Enter');

    const closer = row.getByRole('button', { name: 'Close rps.best_of', exact: true });
    await expect(closer).toHaveAttribute('aria-expanded', 'true');
    const controls = await closer.getAttribute('aria-controls');
    expect(controls).not.toBeNull();
    await expect(page.locator(`[id="${controls}"]`)).toContainText('Save');

    const { violations } = await new AxeBuilder({ page })
      .include(`[id="${controls}"]`)
      .withTags(TAGS)
      .disableRules(TRACKED_SEPARATELY)
      .setLegacyMode(browserName === 'webkit')
      .analyze();
    expect(violations, describe(violations)).toEqual([]);

    // And the whole screen with it open, which is what the sweep cannot reach.
    const whole = await new AxeBuilder({ page })
      .withTags(TAGS)
      .disableRules(TRACKED_SEPARATELY)
      .setLegacyMode(browserName === 'webkit')
      .analyze();
    expect(whole.violations, describe(whole.violations)).toEqual([]);
  });

  test('every screen has exactly one h1', async ({ page }) => {
    // axe cannot check this: several `<h1>`s is valid HTML and a broken
    // document outline, which is how a screen-reader user loses their place.
    test.setTimeout(navigationBudget());
    await useSession(page, session);

    for (const [route, name] of PAGES) {
      await page.goto(route);
      await expect(page.locator('h1'), `${name} (${route})`).toHaveCount(1);
    }
  });

  test('the skip link is keyboard-reachable and points at a real region', async ({ page }) => {
    await useSession(page, session);

    /*
     * Focused directly rather than by pressing Tab. Tab order depends on which
     * element the browser happened to leave focus on after a navigation, which
     * makes the assertion about the harness rather than about the page — and
     * what actually matters is that the link exists, becomes visible when it
     * has focus (it is `sr-only` until then), and targets a region that is
     * there.
     */
    // `useSession` only hands over cookies; a page still has to be loaded.
    await page.goto('/');

    const skip = page.getByRole('link', { name: /skip to content/iu });
    await skip.focus();

    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await expect(skip).toHaveAttribute('href', '#main');
    await expect(page.locator('#main')).toHaveCount(1);
  });

  test('the sidebar is a landmark and marks the current page', async ({ page }) => {
    // The console's primary navigation is a 200-node tree; without a landmark
    // and `aria-current`, moving around it by keyboard means counting links.
    await useSession(page, session);
    await page.goto('/system/cron');

    const nav = page.getByRole('navigation', { name: /super admin sections/iu });
    await expect(nav).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Cron' })).toHaveAttribute('aria-current', 'page');
  });

  test('the palette meets AA contrast, and only a glass rim leaves text unmeasured', async ({
    page,
  }) => {
    test.skip(admin === undefined, STACK_REQUIRED);
    await useSession(page, session);
    await page.goto('/system/feature-flags', { waitUntil: 'networkidle' });

    const { violations, incomplete } = await new AxeBuilder({ page })
      .withTags(TAGS)
      .withRules(TRACKED_SEPARATELY)
      .analyze();

    expect(violations, describe(violations)).toEqual([]);

    // The kit's buttons keep their glass plate, whose specular rim is a
    // `::before`, so axe answers "needs review" (`pseudoContent`) for their
    // labels; those pairs are computed in contrast.mjs. Any other reason, or a
    // pseudo-element that is not a glass rim, is a ground nobody measured.
    const checks = incomplete.flatMap((entry) =>
      entry.nodes.flatMap((node) =>
        [...node.any, ...node.all].map((check) => ({
          target: node.target.join(' '),
          key: (check.data as { messageKey?: string } | null)?.messageKey ?? '',
          related: (check.relatedNodes ?? []).map((related) => related.target.join(' ')),
        })),
      ),
    );
    const otherReasons = checks.filter((check) => check.key !== 'pseudoContent');
    expect(otherReasons, JSON.stringify(otherReasons)).toEqual([]);
    const notGlass = await page.evaluate(
      (rows) =>
        rows
          .filter(
            (row) =>
              row.related.length === 0 ||
              row.related.some((css) => !document.querySelector(css)?.matches('.jg-glass')),
          )
          .map((row) => `${row.target} over ${row.related.join(', ') || 'nothing named'}`),
      checks,
    );
    expect(notGlass, notGlass.join('; ')).toEqual([]);
  });
});

/** A failure message naming each rule and the nodes it fired on. */
function describe(violations: readonly { id: string; help: string; nodes: unknown[] }[]): string {
  return violations
    .map((entry) => `  ${entry.id}: ${entry.help} (${entry.nodes.length})`)
    .join('\n');
}
