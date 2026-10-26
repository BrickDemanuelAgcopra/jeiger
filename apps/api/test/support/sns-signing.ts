/**
 * A made-up Amazon SNS signer for tests (TASK-174 · PRD §12 q1279).
 *
 * A fresh RSA key and a self-signed certificate issued for an SNS host,
 * minted per test run — nothing here is AWS's, and no test ever fetches a
 * real certificate: `SesEventsService` takes its HTTP through `SNS_HTTP`,
 * which the tests replace with one that hands this certificate back.
 *
 * `sign` builds the string to sign independently of the code under test (the
 * field lists are written out again here from the SNS developer guide), so a
 * mistake in `stringToSign` cannot sign and verify its own error.
 */

import { createSign, webcrypto } from 'node:crypto';

import * as x509 from '@peculiar/x509';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);

export const SNS_TEST_HOST = 'sns.us-east-2.amazonaws.com';
export const SNS_TEST_CERT_URL = `https://${SNS_TEST_HOST}/SimpleNotificationService-test.pem`;
export const SNS_TEST_TOPIC = 'arn:aws:sns:us-east-2:123456789012:jeiger-ses-events';

export interface SnsTestSigner {
  readonly pem: string;
  readonly privateKeyPem: string;
  readonly keys: CryptoKeyPair;
}

/**
 * A key and a certificate for `host` (default: the SNS test host). `reuse`
 * issues the certificate over another signer's key — a certificate whose only
 * fault is the host it names.
 */
export async function snsTestSigner(
  host: string = SNS_TEST_HOST,
  reuse?: SnsTestSigner,
): Promise<SnsTestSigner> {
  const keys =
    reuse?.keys ??
    ((await webcrypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    )) as CryptoKeyPair);
  const now = Date.now();
  const certificate = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: '01',
    name: `CN=${host}`,
    notBefore: new Date(now - 86_400_000),
    notAfter: new Date(now + 86_400_000),
    signingAlgorithm: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    keys,
    extensions: [new x509.SubjectAlternativeNameExtension([{ type: 'dns', value: host }])],
  });
  const pkcs8 = await webcrypto.subtle.exportKey('pkcs8', keys.privateKey);
  const privateKeyPem =
    '-----BEGIN PRIVATE KEY-----\n' +
    (
      Buffer.from(pkcs8)
        .toString('base64')
        .match(/.{1,64}/gu) ?? []
    ).join('\n') +
    '\n-----END PRIVATE KEY-----\n';
  return { pem: certificate.toString('pem'), privateKeyPem, keys };
}

type Fields = Record<string, string | undefined>;

const NOTIFICATION_FIELDS = ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'];
const SUBSCRIPTION_FIELDS = [
  'Message',
  'MessageId',
  'SubscribeURL',
  'Timestamp',
  'Token',
  'TopicArn',
  'Type',
];

/** A signed SNS message, as SNS would POST it. */
export function signedSnsMessage(
  signer: SnsTestSigner,
  fields: Fields & { readonly Type: string },
  version: '1' | '2' = '2',
): Record<string, string> {
  const names = fields.Type === 'Notification' ? NOTIFICATION_FIELDS : SUBSCRIPTION_FIELDS;
  const text = names
    .filter((name) => fields[name] !== undefined)
    .map((name) => `${name}\n${String(fields[name])}\n`)
    .join('');
  const signature = createSign(version === '1' ? 'RSA-SHA1' : 'RSA-SHA256')
    .update(text, 'utf8')
    .sign(signer.privateKeyPem, 'base64');
  const message: Record<string, string> = {
    SignatureVersion: version,
    Signature: signature,
    SigningCertURL: SNS_TEST_CERT_URL,
  };
  for (const [name, value] of Object.entries(fields))
    if (value !== undefined) message[name] = value;
  return message;
}

/** An SES bounce or complaint as SNS's `Message`. */
export function sesFeedback(
  kind: 'Bounce' | 'Complaint',
  addresses: readonly string[],
  bounceType: 'Permanent' | 'Transient' = 'Permanent',
): string {
  return JSON.stringify(
    kind === 'Bounce'
      ? {
          notificationType: 'Bounce',
          bounce: {
            bounceType,
            bouncedRecipients: addresses.map((emailAddress) => ({ emailAddress })),
          },
          mail: { messageId: 'test' },
        }
      : {
          notificationType: 'Complaint',
          complaint: { complainedRecipients: addresses.map((emailAddress) => ({ emailAddress })) },
          mail: { messageId: 'test' },
        },
  );
}
