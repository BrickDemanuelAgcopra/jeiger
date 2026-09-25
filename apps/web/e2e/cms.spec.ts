/**
 * P90b · the CMS on the consumer site (`CMS-1`; ADR-116, PRD §12 q732).
 *
 * TASK-090b's three acceptance lines, each against a live `api-core`,
 * `api-worker` and this app:
 *
 * 1. **A publish reaches the page without waiting out `cacheLife`.** The page
 *    read is `"use cache"`d for `hours`; the second revision is on screen
 *    within seconds only because `api-worker` pushed the tags to
 *    `POST /api/revalidate` and this server expired them.
 * 2. **A menu item gated on a flag, a role or a country appears and
 *    disappears** — decided by the API, for the viewer the request carries.
 * 3. **Accepting new terms is recorded** — asserted in `legal_acceptances`,
 *    not in the prompt's disappearance alone.
 *
 * Documents are written through `/admin/cms/*` with an editor's own token,
 * the routes TASK-090c's console will call, so the publish enqueues the push
 * exactly as it will in production. The `web` menu and the terms are
 * singletons shared with every other spec, so both are **unpublished** after
 * the run: a published menu replaces the built-in header every other spec
 * navigates by, and live terms would put a consent prompt on every page.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { CMS_VISIBLE_TO_ANYONE } from '@jeiger/contracts';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  PUSH_REQUIRED,
  apiLogin,
  publishCms,
  receiverIsConfigured,
  unpublishCms,
} from './support/cms';
import {
  DATABASE_REQUIRED,
  cleanUpAccounts,
  databaseIsLocal,
  enableFlag,
  disableFlag,
  flagStateOf,
  grantInternalRole,
  legalAcceptancesOf,
  restoreFlagState,
  userIdByDisplayName,
} from './support/fixtures';

const PREFIX = 'p90bcms';
const RUN = Date.now().toString(36);
const SLUG = `p90b-${RUN}`;
/** A flag no `/p/*` page reads, so flipping it changes nothing but the menu item. */
const FLAG = 'masonry_home_v2';

const LABELS = {
  everyone: `Everyone ${RUN}`,
  flagged: `Flagged ${RUN}`,
  canada: `Canada ${RUN}`,
  staff: `Staff ${RUN}`,
} as const;

interface Person {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly id: string;
  readonly email: string;
  readonly password: string;
}

let editorToken = '';
let editor: Person;
let reader: Person;
let flagWas = '';
const published: string[] = [];

async function signUp(browser: Browser, role: string): Promise<Person> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const account = freshAccount();
  account.displayName = `${PREFIX} ${role} ${account.displayName}`;
  await registerThroughForm(page, account);
  return {
    context,
    page,
    id: await userIdByDisplayName(account.displayName),
    email: account.email,
    password: account.password,
  };
}

function pageDraft(title: string) {
  return {
    kind: 'about',
    locales: {
      en: {
        title,
        summary: null,
        blocks: [{ type: 'paragraph', text: `Written for run ${RUN}.` }],
        seo: { title: null, description: null },
      },
    },
    ogMediaId: null,
    noindex: true,
  };
}

function menuItem(id: string, label: string, visibility: Record<string, unknown>) {
  return {
    id,
    parentId: null,
    icon: null,
    href: `/p/${SLUG}`,
    labels: { en: label },
    visibility: { ...CMS_VISIBLE_TO_ANYONE, ...visibility },
  };
}

/** The primary navigation, which is where the `web` menu is drawn. */
function primaryNav(page: Page) {
  return page.getByRole('navigation', { name: 'Primary' });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  test.skip(!(await apiIsUp()), API_REQUIRED);
  test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
  test.skip(!(await receiverIsConfigured()), PUSH_REQUIRED);
  test.setTimeout(180_000);

  flagWas = await flagStateOf(FLAG);
  editor = await signUp(browser, 'editor');
  reader = await signUp(browser, 'reader');
  // `super_admin` holds `permission.cms.manage` (§35's column is "Super Admin").
  await grantInternalRole(editor.id, 'super_admin');
  editorToken = await apiLogin(editor.email, editor.password);
});

test.afterAll(async () => {
  await Promise.all(
    published.map(async (id) => unpublishCms(editorToken, id).catch(() => undefined)),
  );
  if (flagWas !== '') await restoreFlagState(FLAG, flagWas);
  await editor?.context.close();
  await reader?.context.close();
  await cleanUpAccounts(PREFIX);
});

test('a publish reaches the page without waiting out its cache lifetime', async () => {
  published.push(await publishCms(editorToken, 'page', SLUG, pageDraft(`First ${RUN}`)));

  const { page } = reader;
  await page.goto(`/p/${SLUG}`);
  // The first read fills the `"use cache"` entry, which lives for hours.
  await expect(page.getByRole('heading', { level: 1, name: `First ${RUN}` })).toBeVisible();

  await publishCms(editorToken, 'page', SLUG, pageDraft(`Second ${RUN}`));

  await expect(async () => {
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: `Second ${RUN}` })).toBeVisible({
      timeout: 1_000,
    });
  }, `the push never arrived. ${PUSH_REQUIRED}`).toPass({ timeout: 30_000 });
});

test('menu items appear and disappear by flag, role and country', async ({ browser }) => {
  await disableFlag(FLAG);
  published.push(
    await publishCms(editorToken, 'nav_menu', 'web', {
      items: [
        menuItem('p90b-everyone', LABELS.everyone, {}),
        menuItem('p90b-flagged', LABELS.flagged, { flags: [FLAG] }),
        menuItem('p90b-canada', LABELS.canada, { countries: ['CA'] }),
        menuItem('p90b-staff', LABELS.staff, { audience: 'signed_in', roles: ['super_admin'] }),
      ],
    }),
  );

  // A signed-in reader holding no role, from nowhere.
  const nav = primaryNav(reader.page);
  await expect(async () => {
    await reader.page.goto(`/p/${SLUG}`);
    await expect(nav.getByRole('link', { name: LABELS.everyone })).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  // The published menu replaced the built-in one.
  await expect(nav.getByRole('link', { name: 'Search' })).toHaveCount(0);
  await Promise.all(
    [LABELS.flagged, LABELS.canada, LABELS.staff].map(async (hidden) =>
      expect(nav.getByRole('link', { name: hidden })).toHaveCount(0),
    ),
  );

  // Role: the editor holds `super_admin`.
  await editor.page.goto(`/p/${SLUG}`);
  await expect(primaryNav(editor.page).getByRole('link', { name: LABELS.staff })).toBeVisible();

  // Flag: on, then off again — a signed-in menu is read per request.
  await enableFlag(FLAG);
  await reader.page.reload();
  await expect(nav.getByRole('link', { name: LABELS.flagged })).toBeVisible();
  await disableFlag(FLAG);
  await reader.page.reload();
  await expect(nav.getByRole('link', { name: LABELS.flagged })).toHaveCount(0);

  // Country: a signed-out visitor the edge places in Canada, and one it does not.
  const origin = new URL(test.info().project.use.baseURL ?? 'http://localhost:3000').origin;
  const canadian = await browser.newContext();
  await canadian.route(`${origin}/**`, async (route) => {
    await route.continue({ headers: { ...route.request().headers(), 'cf-ipcountry': 'CA' } });
  });
  const visitor = await browser.newContext();
  try {
    const inCanada = await canadian.newPage();
    await inCanada.goto(`/p/${SLUG}`);
    await expect(primaryNav(inCanada).getByRole('link', { name: LABELS.canada })).toBeVisible();
    await expect(primaryNav(inCanada).getByRole('link', { name: LABELS.staff })).toHaveCount(0);

    const nowhere = await visitor.newPage();
    await nowhere.goto(`/p/${SLUG}`);
    await expect(primaryNav(nowhere).getByRole('link', { name: LABELS.everyone })).toBeVisible();
    await expect(primaryNav(nowhere).getByRole('link', { name: LABELS.canada })).toHaveCount(0);
  } finally {
    await canadian.close();
    await visitor.close();
  }
});

test('accepting new terms is recorded', async () => {
  const title = `Terms ${RUN}`;
  published.push(
    await publishCms(editorToken, 'legal', 'terms', {
      requiresAcceptance: true,
      locales: {
        en: {
          title,
          blocks: [{ type: 'paragraph', text: `Terms written for run ${RUN}.` }],
          seo: { title: null, description: null },
          changeSummary: `What changed in run ${RUN}.`,
        },
      },
    }),
  );

  const { page } = reader;
  await page.goto(`/p/${SLUG}`);
  const prompt = page.getByRole('region', { name: 'We have updated our policies' });
  await expect(prompt).toBeVisible();
  await expect(prompt.getByText(`What changed in run ${RUN}.`)).toBeVisible();

  // The legal page itself is public and says which version it is.
  await prompt.getByRole('link', { name: `Read the ${title}` }).click();
  await expect(page).toHaveURL(/\/legal\/terms$/u);
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();

  await page
    .getByRole('region', { name: 'We have updated our policies' })
    .getByRole('button', { name: `I accept the ${title}` })
    .click();
  await expect(page.getByRole('region', { name: 'We have updated our policies' })).toHaveCount(0);

  const version = Number(
    await page.locator('[data-legal-version]').getAttribute('data-legal-version'),
  );
  expect(await legalAcceptancesOf(reader.id, 'terms')).toContainEqual({ version, platform: 'web' });
});
