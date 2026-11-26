/**
 * The two `.well-known` documents (PDD §12 universal links; `AUTH-4`).
 *
 * P41 · TASK-041a. These routes have existed since P30 and **no environment has
 * ever set the three values they read**: the Helm chart declared none of them, so
 * every deployment served `{"applinks":{"details":[]}}` and `[]` — the correct
 * answer when no app is associated, and indistinguishable from a deployment that
 * forgot.
 *
 * What this test pins is that both states are produced deliberately, because the
 * distinction is the whole of the failure mode: iOS and Android decline an empty
 * association silently, every deep link opens the browser, and nothing anywhere
 * reports an error. `infra/release/smoke.sh` checks the shape of both documents
 * on every release for the same reason.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

/*
 * `connection()` throws "called outside a request scope" anywhere but inside a
 * real Next render, so a unit test that invokes the handler has to stand in for
 * the request store. Only that one export is replaced; `NextResponse` is the
 * real thing, because the assertions below read its status, headers and body.
 *
 * Mocking it is not mocking away the behaviour under test: what `connection()`
 * buys is that the route is NOT prerendered, and that is asserted separately
 * against the source — and, on every release, against a deployed pod by
 * `smoke.sh`.
 */
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  connection: async () => {},
}));

import { GET as assetlinks } from '@/app/.well-known/assetlinks.json/route';
import { GET as aasa } from '@/app/.well-known/apple-app-site-association/route';

const KEYS = ['APPLE_APP_ID', 'ANDROID_PACKAGE_NAME', 'ANDROID_CERT_FINGERPRINTS'] as const;

afterEach(() => {
  for (const key of KEYS) delete process.env[key];
});

describe('both routes render per request', () => {
  it('awaits `connection()`, so neither is prerendered at build time', async () => {
    // The defect this pins is the one that made P41a's wiring useless: both
    // handlers take no request input, so `next build` prerenders them into a
    // static `.body` and bakes in whatever `process.env` held IN THE BUILDER —
    // nothing. The pod then gets the right `APPLE_APP_ID` from its ConfigMap,
    // ignores it, and serves `{"applinks":{"details":[]}}` for ever.
    //
    // Every layer looked correct: the values file, the ConfigMap, the pod's own
    // `printenv`. Only fetching the document showed it, which is why
    // `smoke.sh` checks the SHAPE and not the status.
    //
    // Asserted on the SOURCE rather than on a runtime property, because there is
    // no runtime property to read: `connection()` is a call inside the handler,
    // and `export const dynamic` — which would have been readable — is refused
    // by Next 16 under `cacheComponents: true`.
    for (const file of [
      'src/app/.well-known/apple-app-site-association/route.ts',
      'src/app/.well-known/assetlinks.json/route.ts',
    ]) {
      // `process.cwd()` is `apps/web` under vitest. Resolved and then CHECKED:
      // an unreadable path previously surfaced as "does not import connection()",
      // which sends the reader to look at the wrong thing entirely.
      const path = resolve(process.cwd(), file);
      const source = readFileSync(path, 'utf8');
      expect(source.length, `${path} is empty or unreadable`).toBeGreaterThan(0);
      expect(source, `${file} does not import connection()`).toContain(
        "import { connection, NextResponse } from 'next/server';",
      );
      expect(source, `${file} does not await connection()`).toContain('await connection();');
    }
  });
});

describe('/.well-known/apple-app-site-association', () => {
  it('associates the origin when APPLE_APP_ID is set', async () => {
    process.env['APPLE_APP_ID'] = 'ABCDE12345.app.jeiger';

    const body = (await (await aasa()).json()) as {
      applinks: { details: { appIDs: string[]; components: Record<string, unknown>[] }[] };
      webcredentials: { apps: string[] };
    };

    expect(body.applinks.details).toHaveLength(1);
    expect(body.applinks.details[0]?.appIDs).toEqual(['ABCDE12345.app.jeiger']);
    // The shared-credential half of `AUTH-4`'s "biometrics fall back to device
    // passcode without exposing credentials" — the password manager needs the
    // site and the app to be the same relying party.
    expect(body.webcredentials.apps).toEqual(['ABCDE12345.app.jeiger']);
  });

  it('excludes /api, /.well-known and /auth before it claims anything', async () => {
    process.env['APPLE_APP_ID'] = 'ABCDE12345.app.jeiger';

    const body = (await (await aasa()).json()) as {
      applinks: { details: { components: { '/': string; exclude?: boolean }[] }[] };
    };
    const components = body.applinks.details[0]?.components ?? [];

    // iOS matches components in order, so an exclusion after a claim never runs.
    // A `/.well-known/*` the app claimed would be the app intercepting the
    // request that establishes the association.
    const firstClaim = components.findIndex((component) => component.exclude !== true);
    const lastExclusion = components.findLastIndex((component) => component.exclude === true);
    expect(lastExclusion).toBeLessThan(firstClaim);
    expect(components.slice(0, 3).map((component) => component['/'])).toEqual([
      '/api/*',
      '/.well-known/*',
      '/auth/*',
    ]);
  });

  it('leaves a Meetup invitation link to the browser, before claiming /events/* (TASK-174, q1282)', async () => {
    process.env['APPLE_APP_ID'] = 'ABCDE12345.app.jeiger';
    const body = (await (await aasa()).json()) as {
      applinks: { details: { components: { '/': string; exclude?: boolean }[] }[] };
    };
    const components = body.applinks.details[0]?.components ?? [];
    const excluded = components.findIndex(
      (component) => component['/'] === '/events/*/rsvp' && component.exclude === true,
    );
    const events = components.findIndex(
      (component) => component['/'] === '/events/*' && component.exclude !== true,
    );
    expect(excluded).toBeGreaterThanOrEqual(0);
    expect(excluded).toBeLessThan(events);
  });

  it('claims the affiliate link, so a partner’s shared address opens the app (TASK-106s)', async () => {
    process.env['APPLE_APP_ID'] = 'ABCDE12345.app.jeiger';
    const { affiliateLinkPath } = await import('@jeiger/contracts');

    const body = (await (await aasa()).json()) as {
      applinks: { details: { components: { '/': string; exclude?: boolean }[] }[] };
    };
    const claimed = (body.applinks.details[0]?.components ?? [])
      .filter((component) => component.exclude !== true)
      .map((component) => component['/']);
    // Built from the contract, so a moved prefix fails here rather than on a phone.
    expect(claimed).toContain(`${affiliateLinkPath('ABCDEFGHJK').replace(/[^/]+$/u, '')}*`);
  });

  it('claims a tournament page, so a shared tournament link opens the app (TASK-244g)', async () => {
    process.env['APPLE_APP_ID'] = 'ABCDE12345.app.jeiger';
    const { tournamentPath } = await import('@jeiger/contracts');

    const body = (await (await aasa()).json()) as {
      applinks: { details: { components: { '/': string; exclude?: boolean }[] }[] };
    };
    const claimed = (body.applinks.details[0]?.components ?? [])
      .filter((component) => component.exclude !== true)
      .map((component) => component['/']);
    // Built from the contract, so a moved prefix fails here rather than on a phone.
    expect(claimed).toContain(`${tournamentPath('t-1').replace(/[^/]+$/u, '')}*`);
  });

  it('serves an empty association when nothing is configured', async () => {
    const response = await aasa();
    const body = (await response.json()) as { applinks: { details: unknown[] } };

    // 200 with an empty document, not a 404: the file must exist for Apple to
    // fetch it at all, and "no app is associated" is a true statement.
    expect(response.status).toBe(200);
    expect(body.applinks.details).toEqual([]);
  });

  it('is served as application/json despite the extensionless path', async () => {
    // Apple requires this exact type and the path has no `.json` on it, so the
    // header is set by hand — which is the sort of thing a refactor drops.
    expect((await aasa()).headers.get('Content-Type')).toBe('application/json');
  });
});

describe('/.well-known/assetlinks.json', () => {
  it('associates the origin when the package and a fingerprint are set', async () => {
    process.env['ANDROID_PACKAGE_NAME'] = 'com.jeiger';
    process.env['ANDROID_CERT_FINGERPRINTS'] = 'AA:BB:CC';

    const body = (await (await assetlinks()).json()) as {
      relation: string[];
      target: { namespace: string; package_name: string; sha256_cert_fingerprints: string[] };
    }[];

    expect(body).toHaveLength(1);
    expect(body[0]?.target.package_name).toBe('com.jeiger');
    expect(body[0]?.target.sha256_cert_fingerprints).toEqual(['AA:BB:CC']);
    expect(body[0]?.relation).toContain('delegate_permission/common.handle_all_urls');
    expect(body[0]?.relation).toContain('delegate_permission/common.get_login_creds');
  });

  it('lists both certificates during a Play App Signing migration', async () => {
    // An app signed by Play App Signing has an upload certificate and a
    // Play-managed one, and the association breaks for one half of the users if
    // only one is listed.
    process.env['ANDROID_PACKAGE_NAME'] = 'com.jeiger';
    process.env['ANDROID_CERT_FINGERPRINTS'] = ' AA:BB , CC:DD ,, ';

    const body = (await (await assetlinks()).json()) as {
      target: { sha256_cert_fingerprints: string[] };
    }[];

    expect(body[0]?.target.sha256_cert_fingerprints).toEqual(['AA:BB', 'CC:DD']);
  });

  it('serves an empty statement list when either half is missing', async () => {
    // A package name with no fingerprint is not half an association — Android
    // rejects the statement — so both halves are required together.
    process.env['ANDROID_PACKAGE_NAME'] = 'com.jeiger';
    expect(await (await assetlinks()).json()).toEqual([]);

    delete process.env['ANDROID_PACKAGE_NAME'];
    process.env['ANDROID_CERT_FINGERPRINTS'] = 'AA:BB';
    expect(await (await assetlinks()).json()).toEqual([]);
  });
});
