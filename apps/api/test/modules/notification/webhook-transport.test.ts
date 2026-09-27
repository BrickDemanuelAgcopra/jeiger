/**
 * `NodeWebhookTransport` against a loopback receiver (P91c · `INT-1`; ADR-120):
 * it connects to the address that was checked rather than to whatever the
 * name resolves to now, bounds the whole exchange, and reports a receiver's
 * status. Also the resolver's refusals and the rest of `networkErrorCode`.
 */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  NodeWebhookTransport,
  WebhookTargetError,
  networkErrorCode,
  resolveWebhookTarget,
  type WebhookTransport,
} from '../../../src/modules/notification/webhooks/webhook-transport.js';

let server: Server;
let port = 0;
const received: { url: string; headers: Record<string, unknown>; body: string }[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on('end', () => {
      received.push({ url: request.url ?? '', headers: { ...request.headers }, body });
      if (request.url === '/slow') return; // never answers
      response.statusCode = request.url === '/gone' ? 410 : 204;
      response.end();
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
});

describe('NodeWebhookTransport', () => {
  const transport = new NodeWebhookTransport();
  const target = { address: '127.0.0.1', family: 4 as const };

  it('resolves an IP literal to itself, v4 and v6', async () => {
    expect(await transport.resolve('10.1.2.3')).toEqual([{ address: '10.1.2.3', family: 4 }]);
    expect(await transport.resolve('::1')).toEqual([{ address: '::1', family: 6 }]);
  });

  it('resolves a name through the system resolver', async () => {
    const addresses = await transport.resolve('localhost');
    expect(addresses.length).toBeGreaterThan(0);
    for (const entry of addresses) expect([4, 6]).toContain(entry.family);
  });

  it('POSTs the body to the checked address, whatever the name is', async () => {
    // The hostname does not resolve anywhere; the transport connects to `target`.
    const url = new URL(`http://webhooks.invalid:${String(port)}/in`);
    const status = await transport.post(url, target, '{"a":1}', { 'x-test': 'yes' }, 2_000);
    expect(status).toBe(204);
    const last = received.at(-1);
    expect(last).toMatchObject({ url: '/in', body: '{"a":1}' });
    expect(last?.headers).toMatchObject({
      'x-test': 'yes',
      'content-type': 'application/json',
      'content-length': '7',
      'user-agent': 'JEIGER-Webhooks/1',
    });
  });

  it('answers a receiver’s own status', async () => {
    const url = new URL(`http://127.0.0.1:${String(port)}/gone`);
    expect(await transport.post(url, target, '{}', {}, 2_000)).toBe(410);
  });

  it('ends an attempt the receiver never answers', async () => {
    const url = new URL(`http://127.0.0.1:${String(port)}/slow`);
    const error: unknown = await transport
      .post(url, target, '{}', {}, 150)
      .catch((e: unknown) => e);
    expect(networkErrorCode(error)).toBe('timeout');
  });

  it('rejects a refused connection', async () => {
    // Port 1 on loopback has nothing listening.
    const url = new URL('http://127.0.0.1:1/');
    const error: unknown = await transport
      .post(url, target, '{}', {}, 2_000)
      .catch((e: unknown) => e);
    expect(networkErrorCode(error)).toBe('connection_refused');
  });
});

const transportOver = (resolve: WebhookTransport['resolve']): WebhookTransport => ({
  resolve,
  post: async () => 200,
});

const coded = (code: string) => Object.assign(new Error('x'), { code });

describe('resolveWebhookTarget', () => {
  const url = new URL('https://hooks.example.com/');
  const transport = transportOver;

  it('names a failed lookup and an empty answer as dns_failed', async () => {
    await expect(
      resolveWebhookTarget(
        transport(async () => {
          throw new Error('ENOTFOUND');
        }),
        url,
        false,
      ),
    ).rejects.toMatchObject({ code: 'dns_failed' });
    await expect(
      resolveWebhookTarget(
        transport(async () => []),
        url,
        false,
      ),
    ).rejects.toBeInstanceOf(WebhookTargetError);
  });

  it('lets a private address through only when allowed', async () => {
    const privateHost = transport(async () => [{ address: '10.0.0.1', family: 4 }]);
    await expect(resolveWebhookTarget(privateHost, url, false)).rejects.toMatchObject({
      code: 'forbidden_address',
    });
    expect(await resolveWebhookTarget(privateHost, url, true)).toEqual({
      address: '10.0.0.1',
      family: 4,
    });
  });
});

describe('networkErrorCode', () => {
  it('names each network failure it knows', () => {
    expect(networkErrorCode(coded('ETIMEDOUT'))).toBe('timeout');
    expect(networkErrorCode(coded('ECONNRESET'))).toBe('connection_reset');
    expect(networkErrorCode(coded('EPIPE'))).toBe('connection_reset');
    expect(networkErrorCode(coded('ENOTFOUND'))).toBe('dns_failed');
    expect(networkErrorCode(coded('EAI_AGAIN'))).toBe('dns_failed');
    expect(networkErrorCode(coded('ERR_TLS_CERT_ALTNAME_INVALID'))).toBe('tls_failed');
    expect(networkErrorCode(coded('EHOSTUNREACH'))).toBe('network_error');
    expect(networkErrorCode(null)).toBe('network_error');
    expect(networkErrorCode({ code: 42 })).toBe('network_error');
  });
});
