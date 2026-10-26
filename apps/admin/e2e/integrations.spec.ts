/**
 * Integrations and API Plans & Metering, in a browser (P91d · TASK-091d;
 * `INT-1`, `MON-3`; ADR-118, ADR-120).
 *
 * ## The acceptance: a tier written in the console masks a key's response
 *
 * Proved end to end, because every half of it is somebody else's code: the
 * console writes the tier through `/admin/api/plans`, a business makes an
 * application and a key on **its own** developer portal API, and the public
 * gateway masks the key's response by the tier. So the spec creates a tier
 * selling one place field, puts it on sale, has the business mint a real key,
 * reads a place with it — and then widens the tier **in the console** and
 * reads the same place again with the same key.
 *
 * `business.api_fields` is set to three fields for the run, so the ceiling is
 * wider than the tier: what comes back is decided by the tier, which is the
 * claim. `phone` is inside the ceiling and never sold by the tier, and never
 * comes back.
 *
 * The console's abuse control closes the loop: revoking the key on the
 * application's page makes the next call a 401.
 *
 * ## Who is signed in
 *
 * The **Developer/API** internal role — `permission.api.read` and
 * `permission.api.manage` and nothing else — rather than a Super Admin, so a
 * control drawn on a permission the role lacks would show up here. A Read-only
 * Auditor sees the same screens with no form.
 */

import { expect, test, type Cookie } from '@playwright/test';
import {
  ApiAbuseDetectionPageSchema,
  ApiApplicationPageSchema,
  ApiInvoicePageSchema,
  ApiKeySchema,
  ApiOauthClientSchema,
  ApiPlanSchema,
  ApiUsageMonthSchema,
  ApiUsageReportSchema,
  IntegrationErrorPageSchema,
  IntegrationProviderListSchema,
  WebhookEndpointSchema,
  WebhookTopicViewSchema,
} from '@jeiger/contracts';
import { z } from 'zod';

import { sessionCookies, useSession } from './support/console';
import {
  accessTokenFor,
  API_BASE_URL,
  apiIsUp,
  apiPlanIdOf,
  cleanUpAccounts,
  cleanUpApiCallers,
  databaseIsLocal,
  globalConfigValue,
  integrationProviderRow,
  mintApiKey,
  publicApiRead,
  relaxInternalMfa,
  restoreGlobalConfig,
  restoreIntegrationProvider,
  restoreInternalMfa,
  seedApiCaller,
  seedStaff,
  STACK_REQUIRED,
  writeConfigEverywhere,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p91dapi';
const TIER_PREFIX = 'p91d_';
const TIER = `${TIER_PREFIX}menu`;
const PLANS = '/monetization/api-plans-metering';

let developer: StaffAccount | undefined;
let caller: { owner: StaffAccount; businessId: string } | undefined;
let session: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];
let apiFieldsBefore: { value: unknown } | undefined;
let brevoBefore: Awaited<ReturnType<typeof integrationProviderRow>>;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  await cleanUpApiCallers(PREFIX, TIER_PREFIX);
  await cleanUpAccounts(PREFIX);

  apiFieldsBefore = await globalConfigValue('business.api_fields');
  await writeConfigEverywhere('business.api_fields', ['name', 'website', 'phone']);
  brevoBefore = await integrationProviderRow('email.brevo');

  developer = await seedStaff({ prefix: `${PREFIX}dev`, role: 'developer_api' });
  const auditor = await seedStaff({ prefix: `${PREFIX}ro`, role: 'readonly_auditor' });
  caller = await seedApiCaller(`${PREFIX}biz`);
  session = await sessionCookies(browser, developer);
  auditorSession = await sessionCookies(browser, auditor);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  await cleanUpApiCallers(PREFIX, TIER_PREFIX);
  await cleanUpAccounts(PREFIX);
  await restoreGlobalConfig('business.api_fields', apiFieldsBefore);
  await restoreIntegrationProvider('email.brevo', brevoBefore);
  await restoreInternalMfa();
});

test.describe('the public API console', () => {
  test.describe.configure({ mode: 'serial' });

  let secret = '';
  let applicationId = '';

  test('a tier written in the console masks a key’s response', async ({ page }) => {
    test.skip(developer === undefined || caller === undefined, STACK_REQUIRED);
    test.setTimeout(120_000);
    await useSession(page, session);
    await page.goto(PLANS);
    await expect(
      page.getByRole('heading', { level: 1, name: 'API Plans & Metering' }),
    ).toBeVisible();

    // Create: a draft selling places:read and one field of a place.
    const create = page.getByTestId('api-plan-create');
    await create.getByLabel('Tier slug').fill(TIER);
    await create.getByLabel('Tier name').fill('P91d Menu');
    await create.getByLabel('Calls included a month').fill('1000');
    await create.getByLabel('Calls a minute').fill('60');
    await create.getByLabel('Monthly price (minor units)').fill('0');
    await create.getByLabel('Price currency').fill('GBP');
    await create.getByRole('checkbox', { name: 'places:read', exact: true }).check();
    await create
      .getByRole('group', { name: 'Fields — places' })
      .getByRole('checkbox', { name: 'name', exact: true })
      .check();
    await create.getByRole('button', { name: 'Create tier' }).click();
    await expect(page.getByText('The tier is created as a draft')).toBeVisible();

    // On sale — the button exists because draft → active is a move the service allows.
    await page.getByRole('button', { name: 'Put on sale: P91d Menu' }).click();
    await expect(page.getByText('The tier is on sale.')).toBeVisible();

    const planId = await apiPlanIdOf(TIER);
    expect(planId).toBeDefined();
    if (planId === undefined || caller === undefined) return;

    // The business makes an application and a key on its own portal API.
    const minted = await mintApiKey({
      owner: caller.owner,
      businessId: caller.businessId,
      apiPlanId: planId,
      scopes: ['places:read'],
    });
    secret = minted.secret;
    applicationId = minted.applicationId;

    const first = await publicApiRead(`/places/${caller.businessId}`, secret);
    expect(first.status).toBe(200);
    expect(Object.keys(first.body).toSorted()).toEqual(['id', 'name']);

    // Widen the tier in the console: website is now sold; phone never is.
    await page.reload();
    const edit = page.getByTestId(`api-plan-edit-${TIER}`);
    await page.getByText(`Open the terms of ${TIER}`).click();
    await edit
      .getByRole('group', { name: 'Fields — places' })
      .getByRole('checkbox', { name: 'website', exact: true })
      .check();
    await edit.getByRole('button', { name: 'Save P91d Menu' }).click();
    await expect(edit.getByText('Saved. Every application on this tier')).toBeVisible();

    await expect
      .poll(async () =>
        Object.keys(
          (await publicApiRead(`/places/${caller?.businessId ?? ''}`, secret)).body,
        ).toSorted(),
      )
      .toEqual(['id', 'name', 'website']);
  });

  test('the application is on the console, and revoking its key refuses the next call', async ({
    page,
  }) => {
    test.skip(secret === '' || caller === undefined, STACK_REQUIRED);
    await useSession(page, session);
    await page.goto('/integrations/apis-keys-oauth');
    await page.getByRole('link', { name: 'Menu sync' }).first().click();
    await expect(page.getByRole('heading', { level: 1, name: 'Menu sync' })).toBeVisible();
    await expect(page.getByText(/tier P91d Menu · version 1/u)).toBeVisible();

    await page.getByRole('button', { name: 'Revoke server' }).click();
    await expect(page.getByText('The key is revoked.')).toBeVisible();
    await expect(page.getByRole('cell', { name: 'revoked' })).toBeVisible();
    expect(page.url()).toContain(applicationId);

    const after = await publicApiRead(`/places/${caller?.businessId ?? ''}`, secret);
    expect(after.status).toBe(401);
  });

  test('a failover priority is offered only where a kind fails over, and saves', async ({
    page,
  }) => {
    test.skip(developer === undefined, STACK_REQUIRED);
    await useSession(page, session);
    await page.goto('/integrations/email-sms-push');

    const brevo = page.getByTestId('provider-email.brevo');
    await brevo.getByLabel('Failover priority').fill('7');
    await brevo.getByRole('button', { name: 'Save Brevo' }).click();
    await expect(brevo.getByText('Saved. Every process reads')).toBeVisible();
    await page.reload();
    await expect(
      page.getByTestId('provider-email.brevo').getByLabel('Failover priority'),
    ).toHaveValue('7');

    // SMS never fails over, so Telnyx's form has no priority to refuse.
    await expect(
      page.getByTestId('provider-sms.telnyx').getByLabel('Failover priority'),
    ).toHaveCount(0);
  });

  test('every read the console makes parses with the schema it is parsed with', async () => {
    /*
     * A console read that fails its parse renders "could not be read" and
     * throws nothing (P51, six sightings), so a drifted `.strict()` schema is
     * invisible from the page. This holds each real answer to the schema
     * `lib/server/integrations.ts` parses it with.
     */
    test.skip(developer === undefined || applicationId === '', STACK_REQUIRED);
    if (developer === undefined) return;
    const token = await accessTokenFor(developer);
    const reads: readonly (readonly [string, z.ZodType])[] = [
      ['/admin/integrations/providers', IntegrationProviderListSchema],
      ['/admin/integrations/errors?limit=25', IntegrationErrorPageSchema],
      ['/admin/integrations/webhook-topics', z.array(WebhookTopicViewSchema)],
      ['/admin/integrations/webhooks', z.array(WebhookEndpointSchema)],
      ['/admin/api/plans', z.array(ApiPlanSchema)],
      ['/admin/api/applications?limit=50&offset=0', ApiApplicationPageSchema],
      [`/admin/api/applications/${applicationId}/keys`, z.array(ApiKeySchema)],
      [`/admin/api/applications/${applicationId}/oauth-clients`, z.array(ApiOauthClientSchema)],
      [`/admin/api/applications/${applicationId}/usage`, ApiUsageReportSchema],
      [`/admin/api/applications/${applicationId}/months`, z.array(ApiUsageMonthSchema)],
      ['/admin/api/invoices?limit=50&offset=0', ApiInvoicePageSchema],
      ['/admin/api/detections?limit=50&offset=0', ApiAbuseDetectionPageSchema],
    ];
    for (const [path, schema] of reads) {
      // eslint-disable-next-line no-await-in-loop -- a dozen reads, reported one by one
      const response = await fetch(`${API_BASE_URL}${path}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15_000),
      });
      expect(response.status, path).toBe(200);
      // eslint-disable-next-line no-await-in-loop -- the same read's body
      const parsed = schema.safeParse(await response.json());
      expect(parsed.success, `${path}: ${parsed.error?.message ?? ''}`).toBe(true);
    }
  });

  test('a Read-only Auditor reads every screen and is offered no form', async ({ page }) => {
    test.skip(developer === undefined, STACK_REQUIRED);
    await useSession(page, auditorSession);

    await page.goto(PLANS);
    await expect(page.getByRole('cell', { name: /P91d Menu/u })).toBeVisible();
    await expect(page.getByTestId('api-plan-create')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Retire/u })).toHaveCount(0);

    await page.goto('/integrations/email-sms-push');
    await expect(page.getByRole('heading', { level: 1, name: 'Email/SMS/Push' })).toBeVisible();
    await expect(page.getByRole('cell', { name: /Brevo/u })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Save / })).toHaveCount(0);

    await page.goto('/integrations/webhooks');
    await expect(page.getByTestId('webhook-create')).toHaveCount(0);
  });
});
