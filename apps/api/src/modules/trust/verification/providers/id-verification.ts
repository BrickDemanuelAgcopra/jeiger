/**
 * Government-ID verification through a provider — feature map §30 row 2,
 * "third-party provider (e.g., Veriff)" (P70 · `VER-1`; ADR-078).
 *
 * `IdVerificationAdapter` is the provider abstraction the P70 prompt names; the
 * one shipped adapter is Veriff's, checked against its API reference
 * (devdocs.veriff.com):
 *
 * - **A session** is `POST {VERIFF_BASE_URL}/v1/sessions` with the API key in
 *   `X-AUTH-CLIENT`; that one route takes no request signature. The answer's
 *   `verification.url` is where the person finishes on Veriff's own page, and
 *   `verification.id` is the session id every later webhook names.
 *   `vendorData` carries JEIGER's attempt id and nothing about the person.
 * - **The decision webhook** is signed: `X-HMAC-SIGNATURE` is the lowercase
 *   hex HMAC-SHA256 of the **raw** request body under the shared secret
 *   (Veriff's own Python example prefixes `sha256=`, so the prefix is
 *   tolerated). Compared in constant time; any mismatch is a refusal.
 *
 * **Secrets are environment values** (`VERIFF_API_KEY`, `VERIFF_SHARED_SECRET`,
 * reserved by TASK-002 in `verificationEnv`) and the base URL defaults to the
 * documented station API. An adapter whose secrets are not deployed reports
 * itself unconfigured and ID verification answers "unavailable" — the
 * `oauth.providers` rule: unavailable, not broken.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { z } from 'zod';
import {
  ID_DOCUMENT_TYPES,
  PROVIDER_DECISION_STATUSES,
  type IdDocumentType,
  type IdVerificationProvider,
  type ProviderDecisionStatus,
} from '@jeiger/contracts';

import { EnvService } from '../../../../env/env.service.js';

/** Veriff's documented station API, used when `VERIFF_BASE_URL` is unset. */
export const VERIFF_DEFAULT_BASE_URL = 'https://stationapi.veriff.com';

const PROVIDER_TIMEOUT_MS = 10_000;

export interface IdSessionRequest {
  /** JEIGER's attempt id — the only thing about the attempt the provider is told. */
  readonly vendorData: string;
  readonly documentType: IdDocumentType;
  /** The request's country, as the document country hint. */
  readonly country: string | null;
}

export interface IdSession {
  readonly sessionId: string;
  readonly url: string;
}

/** What a decision webhook said, reduced to what JEIGER keeps or needs to decide. */
export interface IdProviderDecisionPayload {
  readonly sessionId: string;
  readonly status: ProviderDecisionStatus;
  /** Read to decide "under age on the day", never stored. */
  readonly dateOfBirth: string | null;
  readonly documentType: IdDocumentType | null;
  readonly documentCountry: string | null;
}

export type WebhookHeaders = Readonly<Record<string, string | string[] | undefined>>;

export interface IdVerificationAdapter {
  readonly name: Exclude<IdVerificationProvider, 'none'>;
  /** Both secrets deployed. */
  configured(): boolean;
  createSession(request: IdSessionRequest): Promise<IdSession>;
  /** Constant-time signature check over the raw body. False on anything missing. */
  verifyWebhook(rawBody: Buffer, headers: WebhookHeaders): boolean;
  /** `null` for a payload that is not a decision (Veriff's event webhooks). */
  parseDecision(body: unknown): IdProviderDecisionPayload | null;
}

/** The provider refused or could not be reached. Never carries a response body. */
export class IdProviderError extends Error {
  constructor(readonly status: number) {
    super(`the ID provider answered ${status === 0 ? 'with a network error' : `HTTP ${status}`}`);
    this.name = 'IdProviderError';
  }
}

/** The slice of `fetch` the adapter uses — a token, so a test supplies one without a network. */
export type VerificationFetch = (
  input: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export const VERIFICATION_FETCH = Symbol.for('jeiger:trust:verification-fetch');

const VeriffSessionAnswerSchema = z.object({
  status: z.literal('success'),
  verification: z.object({
    id: z.string().min(1).max(200),
    url: z.url({ protocol: /^https$/u }),
  }),
});

/*
 * Not `.strict()`: this is a vendor's payload, and a field Veriff adds next
 * month must not turn every decision into a refusal. Unknown keys are dropped.
 */
const VeriffDecisionSchema = z.object({
  status: z.string(),
  verification: z.object({
    id: z.string().min(1).max(200),
    status: z.enum(PROVIDER_DECISION_STATUSES),
    person: z.object({ dateOfBirth: z.string().nullish() }).nullish(),
    document: z.object({ type: z.string().nullish(), country: z.string().nullish() }).nullish(),
  }),
});

@Injectable()
export class VeriffAdapter implements IdVerificationAdapter {
  readonly name = 'veriff' as const;
  private readonly logger = new Logger(VeriffAdapter.name);
  private readonly fetcher: VerificationFetch;

  constructor(
    private readonly env: EnvService,
    @Optional() @Inject(VERIFICATION_FETCH) fetcher?: VerificationFetch,
  ) {
    this.fetcher = fetcher ?? (globalThis.fetch as unknown as VerificationFetch);
  }

  configured(): boolean {
    return this.apiKey() !== undefined && this.sharedSecret() !== undefined;
  }

  async createSession(request: IdSessionRequest): Promise<IdSession> {
    const apiKey = this.apiKey();
    if (apiKey === undefined) throw new IdProviderError(0);

    const base = (this.env.optional('VERIFF_BASE_URL') ?? VERIFF_DEFAULT_BASE_URL).replace(
      /\/+$/u,
      '',
    );
    let response: Awaited<ReturnType<VerificationFetch>>;
    try {
      response = await this.fetcher(`${base}/v1/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-AUTH-CLIENT': apiKey },
        body: JSON.stringify({
          verification: {
            vendorData: request.vendorData,
            document: {
              type: request.documentType,
              ...(request.country === null ? {} : { country: request.country }),
            },
          },
        }),
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
    } catch {
      throw new IdProviderError(0);
    }
    if (!response.ok) throw new IdProviderError(response.status);

    const parsed = VeriffSessionAnswerSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) {
      this.logger.error('Veriff answered a session request with an unexpected shape');
      throw new IdProviderError(response.status);
    }
    return { sessionId: parsed.data.verification.id, url: parsed.data.verification.url };
  }

  verifyWebhook(rawBody: Buffer, headers: WebhookHeaders): boolean {
    const secret = this.sharedSecret();
    const header = headers['x-hmac-signature'];
    const presented = (Array.isArray(header) ? header[0] : header)?.trim().toLowerCase();
    if (secret === undefined || presented === undefined || presented.length === 0) return false;

    const signature = presented.startsWith('sha256=')
      ? presented.slice('sha256='.length)
      : presented;
    if (!/^[0-9a-f]{64}$/u.test(signature)) return false;

    const expected = createHmac('sha256', secret).update(rawBody).digest();
    return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
  }

  parseDecision(body: unknown): IdProviderDecisionPayload | null {
    const parsed = VeriffDecisionSchema.safeParse(body);
    if (!parsed.success) return null;
    const { verification } = parsed.data;
    const type = verification.document?.type ?? null;
    const country = verification.document?.country?.toUpperCase() ?? null;
    return {
      sessionId: verification.id,
      status: verification.status,
      dateOfBirth: verification.person?.dateOfBirth ?? null,
      documentType:
        type !== null && (ID_DOCUMENT_TYPES as readonly string[]).includes(type)
          ? (type as IdDocumentType)
          : null,
      documentCountry: country !== null && /^[A-Z]{2}$/u.test(country) ? country : null,
    };
  }

  private apiKey(): string | undefined {
    return this.env.optional('VERIFF_API_KEY') || undefined;
  }

  private sharedSecret(): string | undefined {
    return this.env.optional('VERIFF_SHARED_SECRET') || undefined;
  }
}

/** Which adapter `verification.id_provider` selects, and whether it can serve. */
@Injectable()
export class IdVerificationProviders {
  private readonly adapters: ReadonlyMap<string, IdVerificationAdapter>;

  constructor(veriff: VeriffAdapter) {
    this.adapters = new Map([[veriff.name, veriff]]);
  }

  /** The adapter for a selection, or `null` for `none` or one whose secrets are absent. */
  usable(selected: IdVerificationProvider): IdVerificationAdapter | null {
    if (selected === 'none') return null;
    const adapter = this.adapters.get(selected);
    return adapter !== undefined && adapter.configured() ? adapter : null;
  }

  /** The adapter a webhook is addressed to, configured or not (it then refuses the signature). */
  byName(name: string): IdVerificationAdapter | null {
    return this.adapters.get(name) ?? null;
  }
}
