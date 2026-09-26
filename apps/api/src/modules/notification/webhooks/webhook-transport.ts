/**
 * How a webhook reaches a receiver somebody else chose (P91c · `INT-1`;
 * ADR-120 §4) — and how it is kept from reaching anything else.
 *
 * A webhook URL is typed by a business, so it is a request JEIGER makes on a
 * stranger's instructions from inside its own network: the classic
 * server-side request forgery. Three rules close it:
 *
 * 1. **Only `https`**, no credentials in the URL, no port below 1024 but 443
 *    (`checkWebhookUrl`), refused when the endpoint is saved and again at
 *    every attempt.
 * 2. **Every address the name resolves to must be public** — loopback,
 *    private, link-local (the cloud metadata address), carrier-grade NAT,
 *    multicast, reserved and the IPv6 equivalents are refused, and a name
 *    with **any** such address is refused whole, so a record set that mixes
 *    one public and one internal address cannot be used to reach the second.
 * 3. **The socket connects to the address that was checked**, through the
 *    `lookup` override the CMS push uses — so a name that answers a public
 *    address to the check and a private one to the connection (DNS rebinding)
 *    still connects to the public one. The URL, and so `Host` and SNI, stays
 *    the name; certificate verification is Node's default.
 *
 * Redirects are not followed (Node's `http` never does) — a 3xx is a failed
 * attempt, because following one would be a second request to a URL nobody
 * checked. The response body is drained and never read.
 *
 * `WEBHOOKS_ALLOW_PRIVATE_TARGETS=true` lifts rules 1's scheme and 2 for a
 * development machine or a test receiver on `127.0.0.1`; it is ignored when
 * `NODE_ENV=production`.
 */

import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest, type RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

export const WEBHOOK_TRANSPORT = Symbol.for('jeiger:webhooks:transport');

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export interface WebhookTransport {
  /** Every address the host resolves to (an IP literal resolves to itself). */
  resolve(hostname: string): Promise<readonly ResolvedAddress[]>;
  /** POST `body` to `url`, connecting to `target`; resolves the HTTP status. */
  post(
    url: URL,
    target: ResolvedAddress,
    body: string,
    headers: Readonly<Record<string, string>>,
    timeoutMs: number,
  ): Promise<number>;
}

/** A refusal with a code the attempt log can store. */
export class WebhookTargetError extends Error {
  constructor(
    readonly code:
      'invalid_url' | 'insecure_scheme' | 'forbidden_port' | 'forbidden_address' | 'dns_failed',
    message: string,
  ) {
    super(message);
    this.name = 'WebhookTargetError';
  }
}

/*
 * RFC 6890's special-purpose registries, IPv4 and IPv6, minus nothing: a
 * webhook has no business reaching any of them.
 */
const FORBIDDEN = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  FORBIDDEN.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  FORBIDDEN.addSubnet(network, prefix, 'ipv6');
}

/** Is this address one a webhook may never reach? An IPv4-mapped IPv6 address is judged as IPv4. */
export function isForbiddenAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  if (family === 4) return FORBIDDEN.check(address, 'ipv4');
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/iu.exec(address)?.[1];
  if (mapped !== undefined) return FORBIDDEN.check(mapped, 'ipv4');
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/iu.exec(address);
  if (hexMapped !== null) {
    const high = Number.parseInt(hexMapped[1] ?? '0', 16);
    const low = Number.parseInt(hexMapped[2] ?? '0', 16);
    return FORBIDDEN.check(
      `${String(high >> 8)}.${String(high & 255)}.${String(low >> 8)}.${String(low & 255)}`,
      'ipv4',
    );
  }
  return FORBIDDEN.check(address, 'ipv6');
}

/**
 * Parse and check a webhook URL's shape. Throws {@link WebhookTargetError}.
 * `allowPrivate` also admits `http` (a test receiver has no certificate).
 */
export function checkWebhookUrl(raw: string, allowPrivate: boolean): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new WebhookTargetError('invalid_url', 'Not a URL.');
  }
  if (url.protocol !== 'https:' && !(allowPrivate && url.protocol === 'http:')) {
    throw new WebhookTargetError('insecure_scheme', 'A webhook URL must use https.');
  }
  if (url.username !== '' || url.password !== '') {
    throw new WebhookTargetError('invalid_url', 'A webhook URL may not carry credentials.');
  }
  if (url.hash !== '') {
    throw new WebhookTargetError('invalid_url', 'A webhook URL may not carry a fragment.');
  }
  const port = url.port === '' ? null : Number(url.port);
  if (!allowPrivate && port !== null && port !== 443 && port < 1024) {
    throw new WebhookTargetError('forbidden_port', 'A webhook URL may not use a system port.');
  }
  const host = url.hostname.replace(/^\[|\]$/gu, '');
  if (!allowPrivate && (host === 'localhost' || host.endsWith('.localhost'))) {
    throw new WebhookTargetError('forbidden_address', 'A webhook may not target this machine.');
  }
  if (!allowPrivate && isIP(host) !== 0 && isForbiddenAddress(host)) {
    throw new WebhookTargetError(
      'forbidden_address',
      'A webhook may not target a private address.',
    );
  }
  return url;
}

/**
 * Resolve `url`'s host and choose the address to connect to: the first, once
 * **every** address has been checked. Throws {@link WebhookTargetError}.
 */
export async function resolveWebhookTarget(
  transport: WebhookTransport,
  url: URL,
  allowPrivate: boolean,
): Promise<ResolvedAddress> {
  const host = url.hostname.replace(/^\[|\]$/gu, '');
  let addresses: readonly ResolvedAddress[];
  try {
    addresses = await transport.resolve(host);
  } catch {
    throw new WebhookTargetError('dns_failed', 'The host could not be resolved.');
  }
  const first = addresses[0];
  if (first === undefined) {
    throw new WebhookTargetError('dns_failed', 'The host resolved to no address.');
  }
  if (!allowPrivate && addresses.some((entry) => isForbiddenAddress(entry.address))) {
    throw new WebhookTargetError(
      'forbidden_address',
      'The host resolves to an address a webhook may not reach.',
    );
  }
  return first;
}

async function resolveAll(hostname: string): Promise<readonly ResolvedAddress[]> {
  const family = isIP(hostname);
  if (family !== 0) return [{ address: hostname, family: family === 6 ? 6 : 4 }];
  const results = await dnsLookup(hostname, { all: true, verbatim: true });
  return results.map((entry) => ({ address: entry.address, family: entry.family === 6 ? 6 : 4 }));
}

/** A short machine code for a network failure — the attempt log's `error_code`. */
export function networkErrorCode(error: unknown): string {
  if (error instanceof WebhookTargetError) return error.code;
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'ETIMEDOUT' || (error instanceof Error && error.message.startsWith('timeout'))) {
    return 'timeout';
  }
  if (code === 'ECONNREFUSED') return 'connection_refused';
  if (code === 'ECONNRESET' || code === 'EPIPE') return 'connection_reset';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'dns_failed';
  if (typeof code === 'string' && (code.startsWith('ERR_TLS') || code.includes('CERT'))) {
    return 'tls_failed';
  }
  return 'network_error';
}

export class NodeWebhookTransport implements WebhookTransport {
  resolve(hostname: string): Promise<readonly ResolvedAddress[]> {
    return resolveAll(hostname);
  }

  post(
    url: URL,
    target: ResolvedAddress,
    body: string,
    headers: Readonly<Record<string, string>>,
    timeoutMs: number,
  ): Promise<number> {
    // Connect to the checked address whatever the name resolves to now.
    const lookup: LookupFunction = (_hostname, options, callback) => {
      if (options.all === true) {
        callback(null, [{ address: target.address, family: target.family }]);
      } else {
        callback(null, target.address, target.family);
      }
    };
    const options: RequestOptions = {
      method: 'POST',
      lookup,
      timeout: timeoutMs,
      headers: {
        ...headers,
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body)),
        'user-agent': 'JEIGER-Webhooks/1',
      },
    };
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;

    return new Promise<number>((resolve, reject) => {
      // The socket timeout is per idle period; this bounds the whole exchange,
      // so a receiver that trickles an endless body still ends the attempt.
      let settled = false;
      const outgoing = send(url, options, (response) => {
        response.resume();
        response.on('end', () => {
          settled = true;
          clearTimeout(deadline);
          resolve(response.statusCode ?? 0);
        });
        response.on('error', (error) => {
          settled = true;
          clearTimeout(deadline);
          reject(error);
        });
      });
      const deadline = setTimeout(() => {
        if (!settled) outgoing.destroy(new Error(`timeout after ${String(timeoutMs)} ms`));
      }, timeoutMs);
      outgoing.on('timeout', () => {
        outgoing.destroy(new Error(`timeout after ${String(timeoutMs)} ms`));
      });
      outgoing.on('error', (error) => {
        settled = true;
        clearTimeout(deadline);
        reject(error);
      });
      outgoing.end(body);
    });
  }
}
