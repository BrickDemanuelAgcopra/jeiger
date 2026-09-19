/**
 * The two store verifiers, run as production runs them (P78 · ADR-086 §2–3).
 *
 * `AppleSignedData` wraps Apple's own `SignedDataVerifier` and
 * `GooglePushVerifier` Google's own `OAuth2Client`; neither is faked. The tests
 * hold the keys: a generated chain with Apple's OIDs, a generated RSA key
 * standing in for Google's published certificates. What they prove is that
 * the checks a forger would have to pass are actually made.
 */

import { generateKeyPairSync, sign as signWith } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  AppleSignatureError,
  AppleSignedData,
} from '../../../../src/modules/commerce/store/apple-signed-data.js';
import {
  GooglePushRefusedError,
  GooglePushVerifier,
} from '../../../../src/modules/commerce/store/google-push-verifier.js';
import {
  appleRenewalInfo,
  appleTestChain,
  appleTransaction,
} from '../../../support/apple-signing.js';

const BUNDLE = 'app.jeiger.test';

async function verifierFor(chain: { rootDer: Buffer }, appAppleId?: number) {
  return new AppleSignedData({
    rootCertificates: [chain.rootDer],
    bundleId: BUNDLE,
    appAppleId,
    onlineChecks: false,
  });
}

describe('AppleSignedData', () => {
  it('verifies a sandbox transaction and says it is sandbox', async () => {
    const chain = await appleTestChain();
    const verifier = await verifierFor(chain);

    const { payload, environment } = await verifier.transaction(chain.sign(appleTransaction()));

    expect(environment).toBe('sandbox');
    expect(payload.originalTransactionId).toBe('2000000000000001');
  });

  it('verifies a production transaction', async () => {
    const chain = await appleTestChain();
    const verifier = await verifierFor(chain, 1_234_567_890);

    const { environment } = await verifier.transaction(
      chain.sign(appleTransaction({ environment: 'Production' })),
    );

    expect(environment).toBe('production');
  });

  it('refuses a transaction for another app as wrong_app', async () => {
    const chain = await appleTestChain();
    const verifier = await verifierFor(chain);

    await expect(
      verifier.transaction(chain.sign(appleTransaction({ bundleId: 'com.other.app' }))),
    ).rejects.toMatchObject({ code: 'wrong_app' });
  });

  it('refuses a chain that does not reach the trusted root', async () => {
    const trusted = await appleTestChain();
    const forger = await appleTestChain();
    const verifier = await verifierFor(trusted);

    await expect(verifier.transaction(forger.sign(appleTransaction()))).rejects.toBeInstanceOf(
      AppleSignatureError,
    );
  });

  it.each([
    ['the leaf', { leafOid: false }],
    ['the intermediate', { intermediateOid: false }],
  ])(
    "refuses a chain whose %s lacks Apple's certificate-policy OID, even from the trusted root",
    async (_label, missing) => {
      const chain = await appleTestChain(missing);
      const verifier = await verifierFor(chain);
      await expect(verifier.transaction(chain.sign(appleTransaction()))).rejects.toMatchObject({
        code: 'invalid_signature',
      });
    },
  );

  it('refuses a payload altered after signing', async () => {
    const chain = await appleTestChain();
    const verifier = await verifierFor(chain);
    const [header, , signature] = chain.sign(appleTransaction()).split('.');
    const altered = Buffer.from(
      JSON.stringify(appleTransaction({ productId: 'jeiger.premium.annual' })),
    ).toString('base64url');

    await expect(verifier.transaction(`${header}.${altered}.${signature}`)).rejects.toMatchObject({
      code: 'invalid_signature',
    });
  });

  it('refuses an Xcode-environment transaction rather than skipping verification', async () => {
    const chain = await appleTestChain();
    const verifier = await verifierFor(chain);

    await expect(
      verifier.transaction(chain.sign(appleTransaction({ environment: 'Xcode' }))),
    ).rejects.toBeInstanceOf(AppleSignatureError);
  });

  it('verifies renewal info only in its own environment', async () => {
    const chain = await appleTestChain();
    const verifier = await verifierFor(chain);
    const renewal = chain.sign(appleRenewalInfo());

    await expect(verifier.renewalInfo(renewal, 'sandbox')).resolves.toMatchObject({
      autoRenewStatus: 1,
    });
    await expect(verifier.renewalInfo(renewal, 'production')).rejects.toBeInstanceOf(
      AppleSignatureError,
    );
  });

  it('verifies a Server Notifications v2 payload', async () => {
    const chain = await appleTestChain();
    const verifier = await verifierFor(chain);
    const signedPayload = chain.sign({
      notificationType: 'DID_RENEW',
      notificationUUID: '6b9a1d2e-0000-4000-8000-000000000001',
      version: '2.0',
      signedDate: Date.parse('2026-09-19T10:00:05Z'),
      data: {
        bundleId: BUNDLE,
        environment: 'Sandbox',
        signedTransactionInfo: chain.sign(appleTransaction()),
        status: 1,
      },
    });

    const { payload, environment } = await verifier.notification(signedPayload);

    expect(environment).toBe('sandbox');
    expect(payload.notificationType).toBe('DID_RENEW');
  });
});

describe('GooglePushVerifier', () => {
  const AUDIENCE = 'https://api.jeiger.test/api/v1/webhooks/google';
  const ACCOUNT = 'rtdn-push@jeiger-test.iam.gserviceaccount.com';
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

  const token = (claims: Record<string, unknown>, kid = 'test-kid') => {
    const now = Math.floor(Date.now() / 1_000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' })).toString(
      'base64url',
    );
    const body = Buffer.from(
      JSON.stringify({
        iss: 'https://accounts.google.com',
        aud: AUDIENCE,
        email: ACCOUNT,
        email_verified: true,
        iat: now,
        exp: now + 3_600,
        sub: '1234567890',
        ...claims,
      }),
    ).toString('base64url');
    const signature = signWith('sha256', Buffer.from(`${header}.${body}`), privateKey);
    return `Bearer ${header}.${body}.${signature.toString('base64url')}`;
  };

  const verifier = (overrides: { audience?: string; serviceAccount?: string } = {}) =>
    new GooglePushVerifier({
      audience: 'audience' in overrides ? overrides.audience : AUDIENCE,
      serviceAccount: 'serviceAccount' in overrides ? overrides.serviceAccount : ACCOUNT,
      certificates: async () => ({ 'test-kid': pem }),
    });

  it("accepts Pub/Sub's token for this subscription", async () => {
    await expect(verifier().verify(token({}))).resolves.toBeUndefined();
  });

  it.each([
    ['another audience', { aud: 'https://elsewhere.test/hook' }],
    ['another service account', { email: 'someone@else.iam.gserviceaccount.com' }],
    ['an unverified email', { email_verified: false }],
    ['another issuer', { iss: 'https://evil.test' }],
    ['an expired token', { iat: 1_000, exp: 2_000 }],
  ])('refuses %s', async (_label, claims) => {
    await expect(verifier().verify(token(claims))).rejects.toMatchObject({
      code: 'invalid_token',
    });
  });

  it('refuses a token signed with a key Google did not publish', async () => {
    await expect(verifier().verify(token({}, 'unknown-kid'))).rejects.toMatchObject({
      code: 'invalid_token',
    });
  });

  it('refuses a missing or malformed header', async () => {
    await expect(verifier().verify(undefined)).rejects.toMatchObject({ code: 'missing_token' });
    await expect(verifier().verify('Basic abc')).rejects.toMatchObject({ code: 'missing_token' });
  });

  it('refuses everything when unconfigured — unconfigured is not unguarded', async () => {
    await expect(verifier({ audience: undefined }).verify(token({}))).rejects.toBeInstanceOf(
      GooglePushRefusedError,
    );
    await expect(verifier({ serviceAccount: undefined }).verify(token({}))).rejects.toMatchObject({
      code: 'unconfigured',
    });
  });
});
