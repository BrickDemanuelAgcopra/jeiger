/**
 * The CMS consoles (P90c · TASK-090c; `CMS-1`; feature map §35, §40).
 *
 * Every assertion that matters is checked where the platform keeps it — the
 * public `/cms/*` reads a consumer surface uses — not only in the console's
 * own text: a publish that rendered "Published." and changed nothing would
 * pass a text assertion (P83d's rule).
 *
 * - A Help/FAQ page is created, given blocks and a picture uploaded against
 *   the draft, and published; `GET /cms/pages/:slug` then answers it.
 * - The API's own refusal — a publish missing the platform's default
 *   language — and a row's schema error each land on the row they name.
 * - A menu item's visibility rule decides who sees it, proved by reading
 *   `GET /cms/navigation/mobile` signed out and signed in.
 * - An announcement from Notifications ▸ Campaigns goes live and comes down.
 * - The Read-only Auditor reads every screen and is offered no control.
 * - The upload BFF refuses every owner type but `cms`.
 * - Link check: every same-origin link on every CMS screen resolves.
 *
 * Shared state is put back: the mobile menu is restored to what it was, and
 * every document this spec published is unpublished (a published document
 * keeps its revisions and cannot be deleted — ADR-116 §1).
 */

/* oxlint-disable no-await-in-loop -- the link check visits one page at a time in one
   tab, and the clean-up unpublishes in order; parallel requests would prove nothing more. */

import { crc32, deflateSync } from 'node:zlib';

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  STACK_REQUIRED,
  accessTokenFor,
  apiIsUp,
  cleanUpAccounts,
  databaseIsLocal,
  relaxInternalMfa,
  restoreInternalMfa,
  seedConsumer,
  seedStaff,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p90c-cms';
const RUN = Date.now().toString(36);
const API_BASE = `${process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001'}/api/v1`;

let editor: StaffAccount | undefined;
let consumer: StaffAccount | undefined;
let editorSession: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];
/** Documents this run published, to take down afterwards. */
const published = new Set<string>();
let mobileBefore:
  | {
      readonly id: string;
      readonly status: string;
      readonly draft: unknown;
      readonly live: unknown;
    }
  | null
  | undefined;
let helpDocumentPath: string | undefined;

test.describe.configure({ mode: 'serial' });

/* ----------------------------------------------------------------- helpers */

async function api<T>(
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  token?: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  return { status: response.status, body: (text.length === 0 ? undefined : JSON.parse(text)) as T };
}

interface Summary {
  readonly id: string;
  readonly key: string;
  readonly status: string;
}
interface Detail extends Summary {
  readonly draft: unknown;
  readonly published: unknown;
}

async function documentByKey(type: string, key: string): Promise<Detail | undefined> {
  if (editor === undefined) return undefined;
  const token = await accessTokenFor(editor);
  const list = await api<{ items: Summary[] }>(
    'GET',
    `/admin/cms/documents?type=${type}&limit=100`,
    token,
  );
  const found = list.body.items.find((item) => item.key === key);
  if (found === undefined) return undefined;
  return (await api<Detail>('GET', `/admin/cms/documents/${found.id}`, token)).body;
}

/** One PNG chunk: length, type, data, CRC. */
function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A solid-colour PNG, built by hand so the spec needs no image library. */
function png(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(8, 8); // bit depth
  header.writeUInt8(2, 9); // truecolour
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x7a)]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** WebKit can leave a field empty after `fill()` (P88d); read it back. */
async function fillChecked(field: ReturnType<Page['locator']>, value: string): Promise<void> {
  await expect(async () => {
    await field.fill(value);
    await expect(field).toHaveValue(value);
  }).toPass();
}

async function createDraft(
  page: Page,
  options: {
    readonly node: string;
    readonly key?: string;
    readonly kind?: string;
    readonly locale?: string;
    readonly title?: string;
    readonly message?: string;
    readonly noun: string;
  },
): Promise<string> {
  await page.goto(options.node);
  await page.getByRole('link', { name: `New ${options.noun}` }).click();
  const form = page.getByTestId('cms-create');
  await expect(form).toBeVisible();
  if (options.key !== undefined) {
    const key = form.locator('[name="key"]');
    if ((await key.evaluate((element) => element.tagName)) === 'SELECT') {
      await key.selectOption(options.key);
    } else {
      await fillChecked(key, options.key);
    }
  }
  if (options.kind !== undefined) await form.locator('[name="kind"]').selectOption(options.kind);
  if (options.locale !== undefined)
    await fillChecked(form.locator('[name="locale"]'), options.locale);
  if (options.title !== undefined) await fillChecked(form.locator('[name="title"]'), options.title);
  if (options.message !== undefined) {
    await fillChecked(form.locator('[name="message"]'), options.message);
  }
  await form.getByRole('button', { name: 'Create draft' }).click();
  await page.waitForURL(/\?done=created$/u);
  await expect(page.getByTestId('cms-outcome').filter({ visible: true })).toContainText(
    'The draft was created',
  );
  return new URL(page.url()).pathname;
}

/** The item ids a navigation read answers. */
function itemIds(view: { items: { id: string }[] }): string[] {
  return view.items.map((entry) => entry.id);
}

/* ------------------------------------------------------------------ set-up */

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  await cleanUpAccounts(PREFIX);
  // Only the Super Admin holds permission.cms.manage (PRD §12 q725).
  editor = await seedStaff({ prefix: `${PREFIX}-sa`, role: 'super_admin' });
  const auditor = await seedStaff({ prefix: `${PREFIX}-ro`, role: 'readonly_auditor' });
  consumer = await seedConsumer(`${PREFIX}-member`);
  editorSession = await sessionCookies(browser, editor);
  auditorSession = await sessionCookies(browser, auditor);

  const mobile = await documentByKey('nav_menu', 'mobile');
  mobileBefore =
    mobile === undefined
      ? null
      : { id: mobile.id, status: mobile.status, draft: mobile.draft, live: mobile.published };
});

test.afterAll(async () => {
  if (editor === undefined) return;
  const token = await accessTokenFor(editor);
  // Put the shared mobile menu back the way it was.
  const mobile = await documentByKey('nav_menu', 'mobile');
  if (mobile !== undefined && mobileBefore !== undefined) {
    if (mobileBefore === null) {
      // It did not exist: a published document cannot be deleted, so it is
      // taken down and its draft emptied.
      if (mobile.status === 'published') {
        await api('POST', `/admin/cms/documents/${mobile.id}/unpublish`, token, {});
      }
      await api('PUT', `/admin/cms/documents/${mobile.id}/draft`, token, { draft: { items: [] } });
    } else if (mobileBefore.status === 'published') {
      await api('PUT', `/admin/cms/documents/${mobile.id}/draft`, token, {
        draft: mobileBefore.live,
      });
      await api('POST', `/admin/cms/documents/${mobile.id}/publish`, token, {});
      await api('PUT', `/admin/cms/documents/${mobile.id}/draft`, token, {
        draft: mobileBefore.draft,
      });
    } else {
      await api('PUT', `/admin/cms/documents/${mobile.id}/draft`, token, {
        draft: mobileBefore.draft,
      });
      if (mobile.status === 'published') {
        await api('POST', `/admin/cms/documents/${mobile.id}/unpublish`, token, {});
      }
    }
  }
  for (const id of published) {
    await api('POST', `/admin/cms/documents/${id}/unpublish`, token, {});
  }
  await cleanUpAccounts(PREFIX);
  await restoreInternalMfa();
});

test.beforeEach(() => {
  test.skip(editor === undefined, STACK_REQUIRED);
});

/* ------------------------------------------------------------------- tests */

test.describe('CMS ▸ Help/FAQ', () => {
  test('creates a page, writes blocks and a picture, and publishes what the site then reads', async ({
    page,
    browserName,
  }) => {
    test.setTimeout(120_000);
    await useSession(page, editorSession);
    const slug = `${PREFIX}-${browserName}-${RUN}`;
    const path = await createDraft(page, {
      node: '/cms/help-faq',
      key: slug,
      kind: 'faq',
      title: 'How do I start?',
      noun: 'page',
    });
    helpDocumentPath = path;
    const editorForm = page.getByTestId('cms-editor').filter({ visible: true });

    // A picture, uploaded against the draft through this console's BFF.
    await editorForm.getByLabel('Upload a picture for this document').setInputFiles({
      name: 'square.png',
      mimeType: 'image/png',
      buffer: png(64, 64),
    });
    await expect(editorForm.getByText('Uploaded.')).toBeVisible({ timeout: 30_000 });

    // Blocks: a question-and-answer pair and an image.
    await editorForm.getByLabel('New block').selectOption('faq');
    await editorForm.getByRole('button', { name: 'Add block' }).click();
    const faq = editorForm.getByTestId('cms-block').nth(0);
    await fillChecked(faq.getByLabel('Question', { exact: true }), 'Is it free?');
    await fillChecked(faq.getByLabel('Answer', { exact: true }), 'Joining is free.');

    await editorForm.getByLabel('New block').selectOption('image');
    await editorForm.getByRole('button', { name: 'Add block' }).click();
    const image = editorForm.getByTestId('cms-block').nth(1);
    await expect(async () => {
      const options = await image
        .getByLabel('Picture', { exact: true })
        .locator('option')
        .allTextContents();
      expect(options.some((text) => text.startsWith('Picture 1'))).toBe(true);
    }).toPass({ timeout: 20_000 });
    await image.getByLabel('Picture', { exact: true }).selectOption({ index: 1 });
    await fillChecked(image.getByLabel('Alternative text', { exact: true }), 'A grey square');

    await editorForm.getByRole('button', { name: 'Save and publish' }).click();
    await page.waitForURL(/\?done=published$/u);
    await expect(page.getByTestId('cms-outcome').filter({ visible: true })).toContainText(
      'Published.',
    );
    await expect(page.getByText('Live: version 1, same as the draft.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'View version 1' })).toBeVisible();

    // The site's read, not the console's text.
    const live = await api<{ kind: string; version: number; blocks: { type: string }[] }>(
      'GET',
      `/cms/pages/${slug}?locale=en`,
    );
    expect(live.status).toBe(200);
    expect(live.body.kind).toBe('faq');
    expect(live.body.version).toBe(1);
    expect(live.body.blocks.map((block) => block.type)).toEqual(['faq', 'image']);
    const document = await documentByKey('page', slug);
    if (document !== undefined) published.add(document.id);

    // The editor, populated, meets WCAG 2.1 AA (colour contrast is tracked
    // separately, as in `a11y.spec.ts`).
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .disableRules(['color-contrast'])
      .analyze();
    expect(violations.map((violation) => violation.id)).toEqual([]);

    // A revision reads back exactly as it went live.
    await page.getByRole('link', { name: 'View version 1' }).click();
    await expect(page.getByTestId('cms-revision').filter({ visible: true })).toContainText(
      'Is it free?',
    );
  });

  test('lands the API’s refusal and a row’s own error on the rows they name', async ({
    page,
    browserName,
  }) => {
    await useSession(page, editorSession);
    // Written in French only: the platform's default language is missing, and
    // only the API's publish says so (`missing_default_locale`).
    await createDraft(page, {
      node: '/cms/seo',
      key: `/${PREFIX}-${browserName}-${RUN}`,
      locale: 'fr',
      title: 'Bonjour',
      noun: 'entry',
    });
    const editorForm = page.getByTestId('cms-editor').filter({ visible: true });
    await editorForm.getByRole('button', { name: 'Publish' }).click();
    const errors = editorForm.getByTestId('cms-errors');
    await expect(errors).toContainText('default language');
    await expect(errors).toContainText('locales');
    // Nothing went live.
    await expect(page.getByText('Never published.')).toBeVisible();

    // A row's own error, under the row: a same-origin path is required.
    await useSession(page, editorSession);
    await page.goto(helpDocumentPath ?? '/cms/help-faq');
    const form = page.getByTestId('cms-editor').filter({ visible: true });
    await form.getByLabel('New block').selectOption('link');
    await form.getByRole('button', { name: 'Add block' }).click();
    const link = form.getByTestId('cms-block').last();
    await fillChecked(link.getByLabel('Link text', { exact: true }), 'Read more');
    await fillChecked(link.getByLabel('Goes to', { exact: true }), 'javascript:alert(1)');
    await form.getByRole('button', { name: 'Save draft' }).click();
    await expect(link).toContainText('or an https:// address');
    // A refusal keeps what was typed.
    await expect(link.getByLabel('Goes to', { exact: true })).toHaveValue('javascript:alert(1)');
  });
});

test.describe('CMS ▸ Navigation', () => {
  test('a menu item’s visibility rule decides who sees it', async ({ page, browserName }) => {
    test.setTimeout(120_000);
    await useSession(page, editorSession);
    const itemId = `p90c-${browserName}-${RUN}`;

    const existing = await documentByKey('nav_menu', 'mobile');
    if (existing === undefined) {
      await createDraft(page, { node: '/cms/navigation', key: 'mobile', noun: 'menu' });
    } else {
      await page.goto(`/cms/navigation/${existing.id}`);
    }
    const form = page.getByTestId('cms-editor').filter({ visible: true });
    await form.getByRole('button', { name: 'Add menu item' }).click();
    const item = form.getByTestId('cms-nav-item').last();
    await fillChecked(item.getByLabel('Id', { exact: true }), itemId);
    await fillChecked(item.getByLabel(/^Label/u), 'Members');
    await fillChecked(item.getByLabel('Goes to', { exact: true }), '/p/members');
    await item.getByLabel('Audience', { exact: true }).selectOption('signed_in');
    await form.getByRole('button', { name: /^(Save and publish|Publish)$/u }).click();
    await page.waitForURL(/\?done=published$/u);

    const anonymous = await api<{ items: { id: string }[] }>('GET', '/cms/navigation/mobile');
    expect(anonymous.status).toBe(200);
    expect(itemIds(anonymous.body)).not.toContain(itemId);
    if (consumer === undefined) throw new Error('No consumer');
    const signedIn = await api<{ items: { id: string }[] }>(
      'GET',
      '/cms/navigation/mobile',
      await accessTokenFor(consumer),
    );
    expect(itemIds(signedIn.body)).toContain(itemId);
  });
});

test.describe('Notifications ▸ Campaigns', () => {
  test('puts an announcement live and takes it down, beside the email and push campaigns', async ({
    page,
    browserName,
  }) => {
    await useSession(page, editorSession);
    await page.goto('/notifications/campaigns');
    // P90e: the planned panel became the email and push half (e2e/campaigns.spec.ts).
    await expect(page.getByRole('heading', { name: 'Email and push campaigns' })).toBeVisible();

    const slug = `${PREFIX}-${browserName}-${RUN}`;
    await createDraft(page, {
      node: '/notifications/campaigns',
      key: slug,
      title: 'Summer is here',
      message: 'New things to do this weekend.',
      noun: 'announcement',
    });
    const form = page.getByTestId('cms-editor').filter({ visible: true });
    await form.getByRole('button', { name: 'Publish' }).click();
    await page.waitForURL(/\?done=published$/u);
    const document = await documentByKey('announcement', slug);
    if (document !== undefined) published.add(document.id);

    const keys = async () =>
      (await api<{ items: { key: string }[] }>('GET', '/cms/announcements')).body.items.map(
        (entry) => entry.key,
      );
    expect(await keys()).toContain(slug);

    await page
      .getByTestId('cms-editor')
      .filter({ visible: true })
      .getByRole('button', { name: 'Unpublish' })
      .click();
    await page.waitForURL(/\?done=unpublished$/u);
    await expect(page.getByTestId('cms-outcome').filter({ visible: true })).toContainText(
      'Taken down',
    );
    expect(await keys()).not.toContain(slug);
  });
});

test.describe('the Read-only Auditor', () => {
  test('reads the CMS and is offered no control', async ({ page }) => {
    await useSession(page, auditorSession);
    await page.goto('/cms/help-faq');
    await expect(page.getByRole('heading', { level: 1, name: 'Help/FAQ' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'New page' })).toHaveCount(0);

    if (helpDocumentPath !== undefined) {
      await page.goto(helpDocumentPath);
      const form = page.getByTestId('cms-editor').filter({ visible: true });
      await expect(form.getByText('This view is read-only.')).toBeVisible();
      await expect(
        form.getByRole('button', { name: /Save|Publish|Unpublish|Delete/u }),
      ).toHaveCount(0);
      await expect(form.getByLabel('Upload a picture for this document')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /Restore version/u })).toHaveCount(0);
    }
  });
});

test.describe('the upload BFF', () => {
  test('refuses every owner type but cms', async ({ page }) => {
    await useSession(page, editorSession);
    await page.goto('/cms');
    const csrf = (await page.context().cookies()).find((cookie) => cookie.name === 'jga_csrf');
    const response = await page.request.post('/api/media', {
      headers: { 'x-jeiger-csrf': csrf?.value ?? '' },
      multipart: {
        ownerType: 'business',
        ownerId: '00000000-0000-4000-8000-000000000000',
        file: { name: 'x.png', mimeType: 'image/png', buffer: png(8, 8) },
      },
    });
    expect(response.status()).toBe(400);
    // And a request without the CSRF header is refused before anything else.
    const forged = await page.request.post('/api/media', {
      multipart: {
        ownerType: 'cms',
        ownerId: '00000000-0000-4000-8000-000000000000',
        file: { name: 'x.png', mimeType: 'image/png', buffer: png(8, 8) },
      },
    });
    expect(forged.status()).toBe(403);
  });
});

test.describe('link check', () => {
  test('every same-origin link on every CMS screen resolves', async ({ page }) => {
    test.setTimeout(180_000);
    await useSession(page, editorSession);
    const screens = [
      '/cms',
      '/cms/homepage',
      '/cms/landing-pages',
      '/cms/featured-content',
      '/cms/help-faq',
      '/cms/legal',
      '/cms/navigation',
      '/cms/seo',
      '/cms/localization',
      '/notifications/campaigns',
      ...(helpDocumentPath === undefined ? [] : [helpDocumentPath]),
    ];
    const seen = new Set<string>();
    for (const screen of screens) {
      await page.goto(screen);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const hrefs = await page
        .locator('main a[href^="/"]')
        .evaluateAll((anchors) => anchors.map((anchor) => anchor.getAttribute('href') ?? ''));
      for (const href of hrefs) seen.add(href);
    }
    expect(seen.size).toBeGreaterThan(10);
    /*
     * Rendered, not grepped: every page's RSC payload carries the not-found
     * boundary's text, so the check is what the page actually draws — its
     * status and its one `h1` — for each link.
     */
    const broken: string[] = [];
    for (const href of seen) {
      const response = await page.goto(href);
      const heading = (await page.getByRole('heading', { level: 1 }).first().textContent()) ?? '';
      const missing = await page.getByText('This page is missing').count();
      if ((response?.status() ?? 0) >= 400 || heading === 'No such screen' || missing > 0) {
        broken.push(`${href} → ${String(response?.status())} ${heading}`);
      }
    }
    expect(broken).toEqual([]);
  });
});
