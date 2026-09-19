/**
 * Authenticating a Google Play Real-time Developer Notification (P78 ·
 * ADR-086 §3).
 *
 * RTDN arrives as a Cloud Pub/Sub **push**: an HTTPS POST whose
 * `Authorization: Bearer` is an OIDC ID token Google signed for the push
 * subscription's service account and audience. The message itself carries no
 * signature — the token is the authentication, so it is checked in full: the
 * RS256 signature against Google's published keys, the issuer, the audience
 * this deployment configured, the expiry, and that the token was minted **for
 * the one service account** the subscription pushes as (`email`, with
 * `email_verified`). Any Google-signed ID token passes the first four; only the
 * last makes it this subscription's.
 *
 * Like `AppleSignedData`, this is the real library in every environment
 * (`OAuth2Client.verifySignedJwtWithCertsAsync`); the integration suite passes
 * its own key as the certificate source and signs tokens with it. With either
 * setting unset the verifier refuses every call — unconfigured is not
 * unguarded (the P58 service-secret rule).
 */

import { OAuth2Client, type Certificates } from 'google-auth-library';

export const GOOGLE_PUSH_VERIFIER = Symbol('GOOGLE_PUSH_VERIFIER');

const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];

export class GooglePushRefusedError extends Error {
  constructor(readonly code: 'unconfigured' | 'missing_token' | 'invalid_token') {
    super(
      code === 'unconfigured'
        ? 'This deployment cannot accept Play notifications.'
        : 'The push token did not verify.',
    );
    this.name = 'GooglePushRefusedError';
  }
}

export interface GooglePushVerifierOptions {
  readonly audience: string | undefined;
  readonly serviceAccount: string | undefined;
  /** Google's published keys in production; a test key in the integration suite. */
  readonly certificates: () => Promise<Certificates>;
}

export class GooglePushVerifier {
  private readonly client = new OAuth2Client();

  constructor(private readonly options: GooglePushVerifierOptions) {}

  /** @throws {GooglePushRefusedError} */
  async verify(authorization: string | undefined): Promise<void> {
    const { audience, serviceAccount } = this.options;
    if (audience === undefined || serviceAccount === undefined) {
      throw new GooglePushRefusedError('unconfigured');
    }
    const match = /^Bearer ([A-Za-z0-9_.-]+)$/u.exec(authorization ?? '');
    if (match?.[1] === undefined) throw new GooglePushRefusedError('missing_token');

    let payload;
    try {
      const ticket = await this.client.verifySignedJwtWithCertsAsync(
        match[1],
        await this.options.certificates(),
        audience,
        GOOGLE_ISSUERS,
      );
      payload = ticket.getPayload();
    } catch {
      throw new GooglePushRefusedError('invalid_token');
    }
    if (payload?.email !== serviceAccount || payload.email_verified !== true) {
      throw new GooglePushRefusedError('invalid_token');
    }
  }
}

/** Production's certificate source: Google's federated sign-on keys (cached by the library). */
export function googleFederatedCertificates(): () => Promise<Certificates> {
  const client = new OAuth2Client();
  return async () => (await client.getFederatedSignonCertsAsync()).certs;
}
