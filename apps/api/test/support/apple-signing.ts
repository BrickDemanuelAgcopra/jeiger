/**
 * An Apple-shaped signing chain for tests (P78).
 *
 * `SignedDataVerifier` — Apple's own library, the one production runs — checks
 * a JWS's `x5c` chain against a trusted root, requires Apple's two
 * certificate-policy OIDs (`1.2.840.113635.100.6.2.1` on the intermediate,
 * `1.2.840.113635.100.6.11.1` on the leaf), checks the dates against the
 * payload's `signedDate`, then the ES256 signature. This builds a real chain
 * with those properties so the verifier runs unmodified: hand it
 * {@link AppleTestChain.rootDer} as the root, sign with {@link AppleTestChain.sign}.
 */

import { KeyObject, sign as signWith, webcrypto } from 'node:crypto';

import * as x509 from '@peculiar/x509';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);

const EC: EcKeyGenParams & EcdsaParams = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
const INTERMEDIATE_OID = '1.2.840.113635.100.6.2.1';
const LEAF_OID = '1.2.840.113635.100.6.11.1';
/** ASN.1 NULL — the extensions' value; Apple's verifier checks presence only. */
const ASN1_NULL = new Uint8Array([0x05, 0x00]);

export interface AppleTestChain {
  /** DER of the trusted root — `AppleSignedData`'s `rootCertificates`. */
  readonly rootDer: Buffer;
  /** Sign a payload as Apple would: ES256, the chain in `x5c`. */
  sign(payload: Record<string, unknown>): string;
}

export async function appleTestChain(
  options: { readonly leafOid?: boolean; readonly intermediateOid?: boolean } = {},
): Promise<AppleTestChain> {
  const notBefore = new Date('2020-01-01T00:00:00Z');
  const notAfter = new Date('2040-01-01T00:00:00Z');
  const generate = () =>
    webcrypto.subtle.generateKey(EC, true, ['sign', 'verify']) as Promise<CryptoKeyPair>;

  const rootKeys = await generate();
  const root = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: '01',
    name: 'CN=JEIGER Test Apple Root',
    notBefore,
    notAfter,
    keys: rootKeys,
    signingAlgorithm: EC,
    extensions: [new x509.BasicConstraintsExtension(true, undefined, true)],
  });

  const intermediateKeys = await generate();
  const intermediate = await x509.X509CertificateGenerator.create({
    serialNumber: '02',
    subject: 'CN=JEIGER Test Apple WWDR',
    issuer: root.subject,
    notBefore,
    notAfter,
    publicKey: intermediateKeys.publicKey,
    signingKey: rootKeys.privateKey,
    signingAlgorithm: EC,
    extensions: [
      new x509.BasicConstraintsExtension(true, 0, true),
      ...(options.intermediateOid === false
        ? []
        : [new x509.Extension(INTERMEDIATE_OID, false, ASN1_NULL)]),
    ],
  });

  const leafKeys = await generate();
  const leaf = await x509.X509CertificateGenerator.create({
    serialNumber: '03',
    subject: 'CN=JEIGER Test StoreKit Signing',
    issuer: intermediate.subject,
    notBefore,
    notAfter,
    publicKey: leafKeys.publicKey,
    signingKey: intermediateKeys.privateKey,
    signingAlgorithm: EC,
    extensions: [
      new x509.BasicConstraintsExtension(false),
      ...(options.leafOid === false ? [] : [new x509.Extension(LEAF_OID, false, ASN1_NULL)]),
    ],
  });

  const leafKey = KeyObject.from(leafKeys.privateKey);
  const x5c = [leaf, intermediate, root].map((cert) =>
    Buffer.from(cert.rawData).toString('base64'),
  );

  return {
    rootDer: Buffer.from(root.rawData),
    sign(payload) {
      const header = Buffer.from(JSON.stringify({ alg: 'ES256', x5c })).toString('base64url');
      const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const signature = signWith('sha256', Buffer.from(`${header}.${body}`), {
        key: leafKey,
        dsaEncoding: 'ieee-p1363',
      });
      return `${header}.${body}.${signature.toString('base64url')}`;
    },
  };
}

/** A StoreKit 2 transaction payload with Apple's field types; override what a test needs. */
export function appleTransaction(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const purchaseDate = Date.parse('2026-09-19T10:00:00Z');
  return {
    transactionId: '2000000000000001',
    originalTransactionId: '2000000000000001',
    webOrderLineItemId: '2000000000000002',
    bundleId: 'app.jeiger.test',
    productId: 'jeiger.plus.monthly',
    subscriptionGroupIdentifier: '21000001',
    purchaseDate,
    originalPurchaseDate: purchaseDate,
    expiresDate: purchaseDate + 30 * 86_400_000,
    quantity: 1,
    type: 'Auto-Renewable Subscription',
    inAppOwnershipType: 'PURCHASED',
    signedDate: purchaseDate + 1_000,
    environment: 'Sandbox',
    transactionReason: 'PURCHASE',
    storefront: 'GBR',
    storefrontId: '143444',
    price: 9_990,
    currency: 'GBP',
    ...overrides,
  };
}

/** Renewal info for the same subscription. */
export function appleRenewalInfo(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    originalTransactionId: '2000000000000001',
    autoRenewProductId: 'jeiger.plus.monthly',
    productId: 'jeiger.plus.monthly',
    autoRenewStatus: 1,
    signedDate: Date.parse('2026-09-19T10:00:02Z'),
    environment: 'Sandbox',
    recentSubscriptionStartDate: Date.parse('2026-09-19T10:00:00Z'),
    ...overrides,
  };
}
