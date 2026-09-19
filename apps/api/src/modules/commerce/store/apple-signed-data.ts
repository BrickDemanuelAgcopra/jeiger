/**
 * Verifying what Apple signed — StoreKit 2 transactions, renewal info and App
 * Store Server Notifications v2 (P78 · `PAY-1` mobile; ADR-086 §2).
 *
 * ## Not behind a port, and why
 *
 * The Stripe rule (`StripeWebhookController`): verification is a **security
 * control**, not an API call, and a fake that "verified" would make every test
 * prove nothing about the thing most worth proving. So this class always runs
 * Apple's own `SignedDataVerifier`: chain to a trusted root, Apple's two
 * certificate-policy OIDs on the leaf and the intermediate, the certificates'
 * dates, the ES256 signature, then the bundle id, the app id and the
 * environment. The integration suite builds a real certificate chain with those
 * OIDs, hands this class that root, signs with the leaf, and this code verifies
 * it exactly as it verifies Apple.
 *
 * `Environment.XCODE` and `Environment.LOCAL_TESTING` are never constructed
 * here: in the library they **skip** verification entirely.
 *
 * ## Production first, then sandbox
 *
 * App Review and TestFlight buy in the sandbox against the production server,
 * so a production deployment sees both (ADR-086 §4). The library checks one
 * environment per verifier and answers `INVALID_ENVIRONMENT` for the other, so
 * two verifiers are held and the sandbox one is asked only on that answer.
 * Whether a sandbox purchase is then *honoured* is `billing.store_sandbox_accepted`,
 * the caller's decision rather than the verifier's.
 *
 * The library will not build a production verifier without the app's App Store
 * id (`APPLE_APP_APPLE_ID`), so a deployment without it verifies the sandbox
 * only — which is exactly the state of an app not yet on sale.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  Environment,
  SignedDataVerifier,
  VerificationException,
  VerificationStatus,
  type JWSRenewalInfoDecodedPayload,
  type JWSTransactionDecodedPayload,
  type ResponseBodyV2DecodedPayload,
} from '@apple/app-store-server-library';
import type { StoreEnvironment } from '@jeiger/contracts';

export const APPLE_SIGNED_DATA = Symbol('APPLE_SIGNED_DATA');

/** Why a signed value was refused. Two answers, because a client can act on neither differently. */
export class AppleSignatureError extends Error {
  constructor(
    readonly code: 'invalid_signature' | 'wrong_app',
    readonly status: VerificationStatus | null,
  ) {
    super(code === 'wrong_app' ? 'Signed for another app.' : 'The signature did not verify.');
    this.name = 'AppleSignatureError';
  }
}

export interface AppleSignedDataOptions {
  /** DER-encoded roots. Apple's are committed in `apps/api/assets/apple-roots/`. */
  readonly rootCertificates: readonly Buffer[];
  readonly bundleId: string;
  /** Required for production notifications; the sandbox omits it. */
  readonly appAppleId?: number | undefined;
  /** OCSP revocation and "now" as the chain's effective date. Off only for a generated test chain. */
  readonly onlineChecks: boolean;
}

export class AppleSignedData {
  private readonly production: SignedDataVerifier | null;
  private readonly sandbox: SignedDataVerifier;

  constructor(readonly options: AppleSignedDataOptions) {
    const roots = [...options.rootCertificates];
    this.production =
      options.appAppleId === undefined
        ? null
        : new SignedDataVerifier(
            roots,
            options.onlineChecks,
            Environment.PRODUCTION,
            options.bundleId,
            options.appAppleId,
          );
    this.sandbox = new SignedDataVerifier(
      roots,
      options.onlineChecks,
      Environment.SANDBOX,
      options.bundleId,
      options.appAppleId,
    );
  }

  /** A signed transaction — from the phone, a notification or the Server API. */
  transaction(
    jws: string,
  ): Promise<{ payload: JWSTransactionDecodedPayload; environment: StoreEnvironment }> {
    return this.either((verifier) => verifier.verifyAndDecodeTransaction(jws));
  }

  /** Signed renewal info. Its environment must be the transaction's. */
  async renewalInfo(
    jws: string,
    environment: StoreEnvironment,
  ): Promise<JWSRenewalInfoDecodedPayload> {
    const verifier = environment === 'production' ? this.production : this.sandbox;
    if (verifier === null) throw new AppleSignatureError('invalid_signature', null);
    try {
      return await verifier.verifyAndDecodeRenewalInfo(jws);
    } catch (error) {
      throw refusal(error);
    }
  }

  /** A Server Notifications v2 `signedPayload`. */
  notification(
    signedPayload: string,
  ): Promise<{ payload: ResponseBodyV2DecodedPayload; environment: StoreEnvironment }> {
    return this.either((verifier) => verifier.verifyAndDecodeNotification(signedPayload));
  }

  private async either<T>(
    verify: (verifier: SignedDataVerifier) => Promise<T>,
  ): Promise<{ payload: T; environment: StoreEnvironment }> {
    if (this.production !== null) {
      try {
        return { payload: await verify(this.production), environment: 'production' };
      } catch (error) {
        if (!isStatus(error, VerificationStatus.INVALID_ENVIRONMENT)) throw refusal(error);
      }
    }
    try {
      return { payload: await verify(this.sandbox), environment: 'sandbox' };
    } catch (error) {
      throw refusal(error);
    }
  }
}

/**
 * Build the verifier from the environment, or `null` when this deployment has
 * no bundle id — Apple billing is then unavailable rather than half-working.
 */
export function appleSignedDataFromEnv(env: {
  readonly bundleId: string | undefined;
  readonly appAppleId: number | undefined;
  readonly rootsDir: string;
  readonly onlineChecks: boolean;
}): AppleSignedData | null {
  if (env.bundleId === undefined) return null;
  const rootCertificates = readdirSync(env.rootsDir)
    .filter((name) => name.endsWith('.cer'))
    .toSorted()
    .map((name) => readFileSync(join(env.rootsDir, name)));
  if (rootCertificates.length === 0) {
    throw new Error(`No Apple root certificates (*.cer) in ${env.rootsDir}.`);
  }
  return new AppleSignedData({
    rootCertificates,
    bundleId: env.bundleId,
    appAppleId: env.appAppleId,
    onlineChecks: env.onlineChecks,
  });
}

function isStatus(error: unknown, status: VerificationStatus): boolean {
  return error instanceof VerificationException && error.status === status;
}

function refusal(error: unknown): AppleSignatureError {
  if (error instanceof AppleSignatureError) return error;
  const status = error instanceof VerificationException ? error.status : null;
  return new AppleSignatureError(
    status === VerificationStatus.INVALID_APP_IDENTIFIER ? 'wrong_app' : 'invalid_signature',
    status,
  );
}
