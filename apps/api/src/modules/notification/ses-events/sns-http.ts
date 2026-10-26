/**
 * The two HTTPS calls the SES webhook makes to Amazon SNS (TASK-174 ·
 * PRD §12 q1279): fetching a signing certificate, and confirming a
 * subscription. A port, so the integration test signs with its own key and
 * certificate and nothing in a test ever calls AWS.
 *
 * Both are called only with a URL `snsHostOf` already accepted — an HTTPS URL
 * on `sns.<region>.amazonaws.com` — and both refuse a redirect (a redirect is a
 * way off that host), stop after five seconds, and read at most 64 KB.
 * Certificates are cached by URL: SNS rotates them rarely and signs every
 * message with the same one.
 */

import { Injectable } from '@nestjs/common';

export interface SnsHttp {
  /** The PEM at a signing-certificate URL. Throws when it cannot be had. */
  certificate(url: string): Promise<string>;
  /** GET a `SubscribeURL`, confirming the subscription. Throws on a non-2xx. */
  confirm(url: string): Promise<void>;
}

export const SNS_HTTP = Symbol.for('jeiger:notification:sns-http');

const TIMEOUT_MS = 5_000;
const MAX_BYTES = 65_536;
const CACHE_MAX = 16;

async function readCapped(response: Response): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (declared > MAX_BYTES) throw new Error('too large');
  const body = await response.arrayBuffer();
  if (body.byteLength > MAX_BYTES) throw new Error('too large');
  return new TextDecoder().decode(body);
}

@Injectable()
export class FetchSnsHttp implements SnsHttp {
  private readonly certificates = new Map<string, string>();

  async certificate(url: string): Promise<string> {
    const cached = this.certificates.get(url);
    if (cached !== undefined) return cached;
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`certificate fetch answered ${String(response.status)}`);
    const pem = await readCapped(response);
    if (this.certificates.size >= CACHE_MAX) this.certificates.clear();
    this.certificates.set(url, pem);
    return pem;
  }

  async confirm(url: string): Promise<void> {
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await readCapped(response);
    if (!response.ok) throw new Error(`subscription confirm answered ${String(response.status)}`);
  }
}
