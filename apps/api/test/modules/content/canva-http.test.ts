/**
 * The Canva HTTP client (TASK-177 · `EVT-18`; PRD §12 q1286), against a fake
 * `fetch`: the token calls authenticate with HTTP Basic and send exactly what
 * Canva's docs name, a token answer without a new refresh token is refused
 * (Canva rotates on every grant), no response body reaches an error, the URL
 * rules hold in production and outside it, and a download is capped as it
 * arrives and never follows a redirect.
 */

import { createHash } from 'node:crypto';
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it, vi } from 'vitest';

import {
  allowedUrl,
  CANVA_SCOPE_ENDPOINTS,
  CANVA_SCOPES,
  CanvaDownloadError,
  CanvaHttp,
  CanvaHttpError,
  pkcePair,
  type CanvaClient,
  type CanvaFetch,
} from '../../../src/modules/content/canva/canva-http.js';

const client: CanvaClient = {
  clientId: 'OC-test-client',
  clientSecret: 'made-up-secret',
  apiBaseUrl: 'https://api.canva.com/rest/',
};
const scratch = mkdtempSync(join(tmpdir(), 'canva-http-'));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function fake(...responses: Response[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (next === undefined) throw new Error('no more responses');
    return next;
  });
  return { http: new CanvaHttp(impl as unknown as CanvaFetch), calls };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('the token endpoint', () => {
  it('exchanges a code with Basic client auth, the verifier and the redirect URI', async () => {
    const { http, calls } = fake(
      json({
        access_token: 'at-1',
        refresh_token: 'rt-1',
        expires_in: 14_400,
        token_type: 'Bearer',
        scope: 'design:content:write design:meta:read',
      }),
    );
    const now = new Date('2026-10-24T10:00:00Z');
    const tokens = await http.exchangeCode(
      client,
      'the-code',
      'v'.repeat(43),
      'https://jeiger.com/api/canva/callback',
      now,
    );
    expect(tokens).toEqual({
      accessToken: 'at-1',
      refreshToken: 'rt-1',
      expiresAt: new Date('2026-10-24T14:00:00Z'),
      scopes: ['design:content:write', 'design:meta:read'],
    });
    expect(calls[0]?.url).toBe('https://api.canva.com/rest/v1/oauth/token');
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers['authorization']).toBe(
      `Basic ${Buffer.from('OC-test-client:made-up-secret').toString('base64')}`,
    );
    expect(Object.fromEntries(calls[0]?.init.body as URLSearchParams)).toEqual({
      grant_type: 'authorization_code',
      code: 'the-code',
      code_verifier: 'v'.repeat(43),
      redirect_uri: 'https://jeiger.com/api/canva/callback',
    });
  });

  it('refreshes with the refresh token alone, and refuses an answer that rotates nothing', async () => {
    const { http, calls } = fake(
      json({ access_token: 'at-2', refresh_token: 'rt-2', expires_in: 14_400 }),
      json({ access_token: 'at-3', expires_in: 14_400 }),
    );
    expect((await http.refresh(client, 'rt-1')).refreshToken).toBe('rt-2');
    expect(Object.fromEntries(calls[0]?.init.body as URLSearchParams)).toEqual({
      grant_type: 'refresh_token',
      refresh_token: 'rt-1',
    });
    await expect(http.refresh(client, 'rt-2')).rejects.toMatchObject({ status: 502 });
  });

  it('never puts a response body in the error, and marks a refused grant', async () => {
    const { http } = fake(json({ error: 'invalid_grant', echoed: 'the-code' }, 400));
    const error = await http.refresh(client, 'rt-spent').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CanvaHttpError);
    expect((error as CanvaHttpError).isAuthorizationFailure).toBe(true);
    expect((error as Error).message).not.toContain('the-code');
    expect((error as Error).message).not.toContain('invalid_grant');
  });
});

describe('designs and exports', () => {
  it('creates a 1080×1080 custom design and reads its edit URL', async () => {
    const { http, calls } = fake(
      json({ design: { id: 'DAF123', urls: { edit_url: 'https://www.canva.com/d/x/edit' } } }),
    );
    expect(await http.createDesign(client, 'at', 'JEIGER event poster')).toEqual({
      id: 'DAF123',
      editUrl: 'https://www.canva.com/d/x/edit',
    });
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      type: 'type_and_asset',
      design_type: { type: 'custom', width: 1080, height: 1080 },
      title: 'JEIGER event poster',
    });
    const headers = (calls[0]?.init.headers ?? {}) as Record<string, string>;
    expect(headers['authorization']).toBe('Bearer at');
  });

  it('exports a PNG at 1080×1080 and reads the job', async () => {
    const { http, calls } = fake(
      json({ job: { id: 'job-1', status: 'in_progress' } }),
      json({
        job: { id: 'job-1', status: 'success', urls: ['https://export-download.canva.com/a'] },
      }),
    );
    expect(await http.createExport(client, 'at', 'DAF123')).toEqual({
      id: 'job-1',
      status: 'in_progress',
      urls: [],
    });
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      design_id: 'DAF123',
      format: { type: 'png', width: 1080, height: 1080, pages: [1] },
    });
    expect((await http.getExport(client, 'at', 'job-1')).urls).toEqual([
      'https://export-download.canva.com/a',
    ]);
    expect(calls[1]?.url).toBe('https://api.canva.com/rest/v1/exports/job-1');
  });

  it('refuses a design answer whose id is not Canva-shaped', async () => {
    const { http } = fake(json({ design: { id: '../x', urls: { edit_url: 'https://x' } } }));
    await expect(http.getDesign(client, 'at', 'DAF123')).rejects.toMatchObject({ status: 502 });
  });
});

describe('the profile (TASK-234: who is connected)', () => {
  it('reads the display name, trimmed, and null when Canva gives none', async () => {
    const { http, calls } = fake(
      json({ profile: { display_name: '  Ada Canva  ' } }),
      json({ profile: {} }),
      json({ profile: { display_name: '   ' } }),
    );
    expect(await http.getProfile(client, 'at')).toEqual({ displayName: 'Ada Canva' });
    expect(await http.getProfile(client, 'at')).toEqual({ displayName: null });
    expect(await http.getProfile(client, 'at')).toEqual({ displayName: null });
    expect(calls[0]?.url).toBe('https://api.canva.com/rest/v1/users/me/profile');
    expect(calls[0]?.init.method).toBe('GET');
  });

  it('throws CanvaHttpError on a refusal, so the caller can leave the name empty', async () => {
    const { http } = fake(json({}, 403));
    await expect(http.getProfile(client, 'at')).rejects.toBeInstanceOf(CanvaHttpError);
  });
});

describe('allowedUrl', () => {
  it('in production: https on a listed host only, a leading dot for subdomains', () => {
    expect(allowedUrl('https://api.canva.com/rest', ['api.canva.com'], true)).toBeDefined();
    expect(allowedUrl('http://api.canva.com/rest', ['api.canva.com'], true)).toBeUndefined();
    expect(allowedUrl('https://api.canva.com.evil.test/', ['api.canva.com'], true)).toBeUndefined();
    expect(allowedUrl('https://api.canva.com:8443/', ['api.canva.com'], true)).toBeUndefined();
    expect(allowedUrl('https://u:p@api.canva.com/', ['api.canva.com'], true)).toBeUndefined();
    expect(allowedUrl('https://www.canva.com/d/edit', ['.canva.com'], true)).toBeDefined();
    expect(allowedUrl('https://canva.com/d/edit', ['.canva.com'], true)).toBeDefined();
    expect(allowedUrl('https://evilcanva.com/', ['.canva.com'], true)).toBeUndefined();
    expect(allowedUrl('http://127.0.0.1:9/x', ['api.canva.com'], true)).toBeUndefined();
    expect(allowedUrl('not a url', ['api.canva.com'], true)).toBeUndefined();
  });

  it('outside production a loopback URL is also accepted, for the tests’ fake Canva', () => {
    expect(allowedUrl('http://127.0.0.1:4010/rest', ['api.canva.com'], false)).toBeDefined();
    expect(allowedUrl('http://10.0.0.5/rest', ['api.canva.com'], false)).toBeUndefined();
  });
});

describe('the download', () => {
  it('streams to the file and refuses redirects', async () => {
    const { http, calls } = fake(new Response(new Uint8Array([1, 2, 3, 4])));
    const path = join(scratch, 'ok.png');
    expect(await http.download(new URL('https://export-download.canva.com/a'), path, 10)).toBe(4);
    expect([...readFileSync(path)]).toEqual([1, 2, 3, 4]);
    expect(calls[0]?.init.redirect).toBe('error');
  });

  it('refuses a declared size over the cap without reading it', async () => {
    const { http } = fake(
      new Response(new Uint8Array(20), { headers: { 'content-length': '20' } }),
    );
    const path = join(scratch, 'declared.png');
    await expect(
      http.download(new URL('https://export-download.canva.com/a'), path, 10),
    ).rejects.toMatchObject({ reason: 'too_large' });
    expect(existsSync(path)).toBe(false);
  });

  it('counts what arrives, whatever the header says, and leaves no file behind', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(8));
        controller.enqueue(new Uint8Array(8));
        controller.close();
      },
    });
    const { http } = fake(new Response(body));
    const path = join(scratch, 'streamed.png');
    const error = await http
      .download(new URL('https://export-download.canva.com/a'), path, 10)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CanvaDownloadError);
    expect((error as CanvaDownloadError).reason).toBe('too_large');
    expect(existsSync(path)).toBe(false);
  });
});

describe('the scopes (least privilege, q1286)', () => {
  it('asks for the three design scopes and profile:read, each with the endpoint that needs it', () => {
    expect(CANVA_SCOPES.toSorted()).toEqual([
      'design:content:read',
      'design:content:write',
      'design:meta:read',
      'profile:read',
    ]);
    for (const endpoints of Object.values(CANVA_SCOPE_ENDPOINTS)) {
      expect(endpoints.length).toBeGreaterThan(0);
    }
    expect(CANVA_SCOPES).not.toContain('asset:read');
    expect(CANVA_SCOPES).not.toContain('asset:write');
  });
});

describe('PKCE (S256, as Canva’s authentication guide asks)', () => {
  it('makes a 43–128 character verifier from the unreserved set, and its SHA-256 challenge', () => {
    const { verifier, challenge } = pkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9._~-]{43,128}$/u);
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
    expect(pkcePair().verifier).not.toBe(verifier);
  });
});
