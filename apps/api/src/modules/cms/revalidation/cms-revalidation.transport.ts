/**
 * How the revalidation push reaches **every** web pod (P90 · `CMS-1`; ADR-116 §4).
 *
 * Next.js keeps a `"use cache"` entry in each server's own memory, so telling
 * one pod to drop a tag leaves the others serving the old page. The push
 * therefore resolves the URL's host to **all** its addresses — a Kubernetes
 * headless Service answers with one per ready pod — and sends the request to
 * each, with the original `Host` header and TLS server name, by overriding
 * the socket's `lookup` rather than rewriting the URL.
 *
 * A port, so a test can resolve a name to the addresses it chooses and a
 * unit test need not open a socket at all.
 */

import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest, type RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';

export const CMS_REVALIDATION_TRANSPORT = Symbol.for('jeiger:cms:revalidation-transport');

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export interface CmsRevalidationTransport {
  /** Every address the host resolves to. */
  resolve(hostname: string): Promise<readonly ResolvedAddress[]>;
  /** POST `body` to `url`, connecting to `target`. Resolves the HTTP status. */
  post(
    url: URL,
    target: ResolvedAddress,
    body: string,
    headers: Readonly<Record<string, string>>,
  ): Promise<number>;
}

/** Long enough for a busy pod, short enough that a hung one fails the attempt and it retries. */
export const REVALIDATION_TIMEOUT_MS = 5_000;

export async function resolveAll(hostname: string): Promise<readonly ResolvedAddress[]> {
  const results = await dnsLookup(hostname, { all: true, verbatim: true });
  return results.map((entry) => ({ address: entry.address, family: entry.family === 6 ? 6 : 4 }));
}

export class NodeRevalidationTransport implements CmsRevalidationTransport {
  constructor(
    private readonly resolver: (
      hostname: string,
    ) => Promise<readonly ResolvedAddress[]> = resolveAll,
    private readonly timeoutMs: number = REVALIDATION_TIMEOUT_MS,
  ) {}

  resolve(hostname: string): Promise<readonly ResolvedAddress[]> {
    return this.resolver(hostname);
  }

  post(
    url: URL,
    target: ResolvedAddress,
    body: string,
    headers: Readonly<Record<string, string>>,
  ): Promise<number> {
    // Connect to this address whatever the name resolves to; the URL — and so
    // the Host header and SNI — stays the name.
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
      timeout: this.timeoutMs,
      headers: {
        ...headers,
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body)),
      },
    };
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;

    return new Promise<number>((resolve, reject) => {
      const outgoing = send(url, options, (response) => {
        // Drain the body so the socket is released; the status is the answer.
        response.resume();
        response.on('end', () => {
          resolve(response.statusCode ?? 0);
        });
        response.on('error', reject);
      });
      outgoing.on('timeout', () => {
        outgoing.destroy(new Error(`no answer within ${String(this.timeoutMs)} ms`));
      });
      outgoing.on('error', reject);
      outgoing.end(body);
    });
  }
}
