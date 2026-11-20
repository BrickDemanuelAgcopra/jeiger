/* oxlint-disable no-await-in-loop -- fixtures are set and restored one row at a time. */
/**
 * Design with Canva on the Meetup form (TASK-177 · `EVT-18`; PRD §12 q1269,
 * q1286), with the flag `canva` on, against a **fake Canva** this spec runs on
 * loopback — no call reaches canva.com.
 *
 * The creator makes a Meetup from a card and, under its cover photo:
 *
 *  1. connects Canva — the browser goes to (fake) Canva's authorization page,
 *     which sends it back to `/api/canva/callback`; the web forwards code and
 *     state, `api-core` exchanges the code with HTTP Basic and the PKCE
 *     verifier whose S256 challenge it sent, and the browser lands on the
 *     edit page, connected;
 *  2. opens the event's 1080×1080 design (a link to Canva's editor);
 *  3. brings it back: `api-core` exports it, downloads the PNG itself and
 *     runs it through the upload pipeline; the web makes it the event's
 *     cover, so `events.cover_media_id` names that media, which has the
 *     image variants;
 *  4. disconnects — revoked at Canva, and the panel offers "Connect Canva".
 *
 * axe on the panel. Fixtures: the listing and venue, `allowEventCreation`,
 * `canva.design` (revoked after), the flag `canva`, and the `canva.*` config
 * rows pointing at the fake — each restored.
 */

import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { crc32, deflateSync } from 'node:zlib';

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { configKey } from '@jeiger/contracts';

import { API_REQUIRED, apiIsUp, freshAccount, hydrated, registerThroughForm } from './support/api';
import { pickCreateEvent } from './support/card-menu';
import {
  allowEventCreation,
  cleanUp,
  cleanUpAccounts,
  cleanUpEvents,
  clearConfig,
  clearFeedOrderCache,
  DATABASE_REQUIRED,
  databaseIsLocal,
  enableFlag,
  eventCoverMedia,
  flagStateOf,
  globalConfigValue,
  grantConsumerCapability,
  makeVenue,
  restoreFlagState,
  revokeConsumerCapability,
  seedListing,
  setConfig,
  userIdByDisplayName,
  type SeededListing,
} from './support/fixtures';

const PREFIX = 'p177canva';
const EDGE = { 'cf-ipcountry': 'CA' } as const;
const FLAGS = ['canva'] as const;
const CONFIG_KEYS = [
  'canva.client_id',
  'canva.redirect_uris',
  'canva.authorize_url',
  'canva.api_base_url',
  'canva.export_hosts',
] as const;

let listing: SeededListing;
const flagsFound = new Map<string, string>();
const configFound = new Map<string, unknown>();

/** One PNG chunk: length, type, data, CRC-32. */
function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A real 1080×1080 PNG — what Canva exports for the design — built here. */
function png(): Buffer {
  const size = 1080;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  const rows = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const at = y * (size * 3 + 1);
    for (let x = 0; x < size; x += 1) {
      rows[at + 1 + x * 3] = (x * 7) % 256;
      rows[at + 2 + x * 3] = (y * 5) % 256;
      rows[at + 3 + x * 3] = 180;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(rows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | undefined;
  readonly body: string;
  readonly query: URLSearchParams;
}

/** Canva's documented paths and shapes, on loopback. */
function fakeCanva(webBase: string): Promise<{ server: Server; base: string; calls: Recorded[] }> {
  const calls: Recorded[] = [];
  const poster = png();
  let base = '';
  const server = createServer((request: IncomingMessage, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    request.on('end', () => {
      const url = new URL(request.url ?? '/', base);
      const path = url.pathname.replace(/^\/rest/u, '');
      calls.push({
        method: request.method ?? '',
        path,
        authorization: request.headers.authorization,
        body,
        query: url.searchParams,
      });
      const json = (payload: unknown): void => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(payload));
      };
      if (path === '/authorize') {
        // Consent granted at once; back to the redirect URI's path on the site under test.
        const back = new URL(
          new URL(url.searchParams.get('redirect_uri') ?? '/').pathname,
          webBase,
        );
        back.searchParams.set('code', 'fake-canva-code');
        back.searchParams.set('state', url.searchParams.get('state') ?? '');
        response.writeHead(302, { location: back.toString() });
        response.end();
        return;
      }
      if (path === '/v1/oauth/token') {
        json({
          access_token: 'fake-access',
          refresh_token: 'fake-refresh',
          expires_in: 14_400,
          token_type: 'Bearer',
          scope: 'design:content:write design:meta:read design:content:read',
        });
        return;
      }
      if (path === '/v1/oauth/revoke') return json({});
      if (path === '/v1/users/me/profile') return json({ profile: { display_name: 'Ada Canva' } });
      if (path === '/v1/designs') {
        return json({
          design: { id: 'DAFfake177', urls: { edit_url: `${base}/edit/DAFfake177` } },
        });
      }
      if (path === '/v1/designs/DAFfake177') {
        return json({
          design: { id: 'DAFfake177', urls: { edit_url: `${base}/edit/DAFfake177` } },
        });
      }
      if (path === '/v1/exports') return json({ job: { id: 'job-177', status: 'in_progress' } });
      if (path === '/v1/exports/job-177') {
        return json({
          job: { id: 'job-177', status: 'success', urls: [`${base}/download/poster.png`] },
        });
      }
      if (path === '/download/poster.png') {
        response.writeHead(200, { 'content-type': 'image/png', 'content-length': poster.length });
        response.end(poster);
        return;
      }
      response.writeHead(404);
      response.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve({ server, base, calls });
    });
  });
}

async function createMeetupFromCard(page: Page, productName: string): Promise<void> {
  const card = page.getByRole('article').filter({ hasText: productName }).first();
  await card.getByRole('button', { name: `More actions for ${productName}` }).click();
  await expect(page.getByRole('menu').first()).toBeVisible();
  await pickCreateEvent(page, 'Create Meetup Event');
  await page.waitForURL(/\/events\/new\?draft=/u);
}

let canva: Awaited<ReturnType<typeof fakeCanva>>;

test.describe('Design with Canva (TASK-177)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ baseURL }) => {
    // Seeding and flag writes ran past the 30 s default on a loaded CI box (TASK-237).
    test.setTimeout(120_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
    canva = await fakeCanva(baseURL ?? 'http://localhost:3000');
    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    listing = await seedListing({ prefix: PREFIX, open: true });
    await makeVenue(listing.businessId);
    await enableFlag('masonry_home_v2');
    await clearFeedOrderCache();
    for (const key of FLAGS) {
      flagsFound.set(key, await flagStateOf(key));
      await enableFlag(key);
    }
    for (const key of CONFIG_KEYS) configFound.set(key, await globalConfigValue(key));
    // The redirect URI api-core derives from its own web base must be allow-listed.
    // No global row on a fresh database: then api-core reads the catalogued default.
    const webBase = String(
      (await globalConfigValue('notification.web_base_url')) ??
        configKey('notification.web_base_url')?.default,
    );
    await setConfig('canva.client_id', 'OC-e2e-fake');
    await setConfig('canva.redirect_uris', [new URL('/api/canva/callback', webBase).toString()]);
    await setConfig('canva.authorize_url', `${canva.base}/authorize`);
    await setConfig('canva.api_base_url', `${canva.base}/rest`);
    await setConfig('canva.export_hosts', ['export-download.canva.com']);
  });

  test.afterAll(async () => {
    canva?.server.close();
    if (!(await databaseIsLocal())) return;
    for (const [key, state] of flagsFound) await restoreFlagState(key, state);
    for (const [key, value] of configFound) {
      if (value === undefined) await clearConfig(key);
      else await setConfig(key, value);
    }
    await revokeConsumerCapability('canva.design');
    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    await cleanUpAccounts(PREFIX);
  });

  test('connect, design, bring the design back as the cover, disconnect', async ({ browser }) => {
    test.setTimeout(300_000);
    const context = await browser.newContext({ extraHTTPHeaders: EDGE });
    const page = await context.newPage();
    const account = freshAccount();
    account.displayName = `${PREFIX} Rosa ${account.displayName}`;
    await registerThroughForm(page, account);
    const userId = await userIdByDisplayName(account.displayName);
    await allowEventCreation(userId, { dateMode: false });
    await grantConsumerCapability('canva.design', true, userId);

    await page.goto('/');
    await createMeetupFromCard(page, listing.productName);
    await page.getByLabel('Title').fill(`${PREFIX} cover ${Date.now().toString(36)}`);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL(/\/events\/[0-9a-f-]{36}\/edit$/u);
    const eventId = /\/events\/([0-9a-f-]{36})\/edit$/u.exec(page.url())?.[1] ?? '';

    /* --- 1. Connect --------------------------------------------------------- */
    await hydrated(page, '[data-testid="canva-cover"] button');
    const panel = page.getByTestId('canva-cover');
    await expect(panel.getByText('Design with Canva')).toBeVisible();
    const axe = await new AxeBuilder({ page })
      .include('[data-testid="canva-cover"]')
      .disableRules(['color-contrast'])
      .analyze();
    expect(axe.violations.map((violation) => violation.id)).toEqual([]);

    await panel.getByRole('button', { name: 'Connect Canva' }).click();
    await page.waitForURL(new RegExp(`/events/${eventId}/edit\\?canva=connected`, 'u'));

    const authorize = canva.calls.find((call) => call.path === '/authorize');
    expect(authorize?.query.get('client_id')).toBe('OC-e2e-fake');
    expect(authorize?.query.get('code_challenge_method')).toBe('S256');
    expect(authorize?.query.get('scope')).toBe(
      'design:content:write design:meta:read design:content:read profile:read',
    );
    // TASK-234: the way back says so, and the panel names the Canva account.
    await expect(panel.getByTestId('canva-outcome')).toContainText('Canva is connected');
    await expect(panel.getByTestId('canva-account')).toHaveText('Connected to Canva as Ada Canva.');
    const exchange = canva.calls.find((call) => call.path === '/v1/oauth/token');
    const form = new URLSearchParams(exchange?.body);
    expect(form.get('code')).toBe('fake-canva-code');
    expect(
      createHash('sha256')
        .update(form.get('code_verifier') ?? '')
        .digest('base64url'),
    ).toBe(authorize?.query.get('code_challenge'));
    expect(exchange?.authorization).toMatch(/^Basic /u);
    // The web never saw the secret: the token call came from api-core, with Basic auth.
    expect(form.has('client_secret')).toBe(false);

    /* --- 2. Open the design ------------------------------------------------- */
    await hydrated(page, '[data-testid="canva-cover"] button');
    await panel.getByRole('button', { name: 'Design in Canva' }).click();
    const open = panel.getByRole('link', { name: 'Open your design in Canva (new tab)' });
    await expect(open).toHaveAttribute('href', `${canva.base}/edit/DAFfake177`);
    await expect(open).toHaveAttribute('target', '_blank');
    const created = canva.calls.find((call) => call.path === '/v1/designs');
    expect(JSON.parse(created?.body ?? '{}')).toMatchObject({
      design_type: { type: 'custom', width: 1080, height: 1080 },
    });

    /* --- 3. Bring it back as the cover --------------------------------------- */
    expect(await eventCoverMedia(eventId)).toBeUndefined();
    await panel.getByRole('button', { name: 'Use my Canva design' }).click();
    await expect(panel.getByRole('status')).toContainText('Your Canva design is the cover');
    expect(canva.calls.some((call) => call.path === '/download/poster.png')).toBe(true);
    const cover = await eventCoverMedia(eventId);
    expect(cover?.id).toMatch(/^[0-9a-f-]{36}$/u);
    // Re-encoded by the upload pipeline, not stored as Canva sent it.
    expect(cover?.variants).toEqual(expect.arrayContaining(['thumb', 'medium']));
    await expect(
      page.getByText('A cover photo is set. Upload another to replace it.'),
    ).toBeVisible();

    /* --- 4. Disconnect ------------------------------------------------------ */
    await hydrated(page, '[data-testid="canva-cover"] button');
    await panel.getByRole('button', { name: 'Disconnect Canva' }).click();
    await expect(panel.getByRole('button', { name: 'Connect Canva' })).toBeVisible();
    await expect
      .poll(() => {
        const revoke = canva.calls.find((call) => call.path === '/v1/oauth/revoke');
        return revoke === undefined ? null : new URLSearchParams(revoke.body).get('token');
      })
      .toBe('fake-refresh');

    await context.close();
  });
});
