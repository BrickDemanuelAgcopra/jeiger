/**
 * An Amazon SNS message over HTTPS, and what makes it one (TASK-174 ·
 * `NOT-3`; PRD §12 q1279).
 *
 * Verified exactly as the SNS developer guide says ("Verifying the signatures
 * of Amazon SNS messages", and the string-to-sign of its Java example,
 * checked 2026-10-24):
 *
 * - the **string to sign** is the message's fields as `name\nvalue\n`, in byte
 *   order of the name — for a `Notification`: `Message`, `MessageId`,
 *   `Subject` (only when present), `Timestamp`, `TopicArn`, `Type`; for a
 *   `SubscriptionConfirmation` or `UnsubscribeConfirmation`: `Message`,
 *   `MessageId`, `SubscribeURL`, `Timestamp`, `Token`, `TopicArn`, `Type`;
 * - `SignatureVersion` `1` is SHA1withRSA, `2` SHA256withRSA; anything else is
 *   refused;
 * - the certificate is fetched over **HTTPS** from an SNS host — the URL's host
 *   must be `sns.<region>.amazonaws.com` — and the certificate itself must be
 *   issued for that host (its subject alternative name), so a certificate
 *   served from somewhere that merely looks right is refused too;
 * - a message whose `TopicArn` is not expected is refused (the service checks
 *   that against `notification.ses_event_topic_arns`).
 *
 * Pure: the fetch is the caller's (`SnsCertificateSource`).
 */

import { createVerify, X509Certificate } from 'node:crypto';

import { z } from 'zod';

export const SNS_MESSAGE_TYPES = [
  'Notification',
  'SubscriptionConfirmation',
  'UnsubscribeConfirmation',
] as const;
export type SnsMessageType = (typeof SNS_MESSAGE_TYPES)[number];

const SnsBase = z.object({
  Type: z.enum(SNS_MESSAGE_TYPES),
  MessageId: z.string().min(1).max(200),
  TopicArn: z.string().min(1).max(512),
  Message: z.string().max(262_144),
  Timestamp: z.string().min(1).max(64),
  SignatureVersion: z.enum(['1', '2']),
  Signature: z.string().min(1).max(4_096),
  SigningCertURL: z.string().min(1).max(2_048),
});

/** The fields that matter; SNS adds others (`UnsubscribeURL`, attributes) that are ignored. */
export const SnsMessageSchema = z.discriminatedUnion('Type', [
  SnsBase.extend({
    Type: z.literal('Notification'),
    Subject: z.string().max(1_024).optional(),
  }),
  SnsBase.extend({
    Type: z.literal('SubscriptionConfirmation'),
    SubscribeURL: z.string().min(1).max(2_048),
    Token: z.string().min(1).max(2_048),
  }),
  SnsBase.extend({
    Type: z.literal('UnsubscribeConfirmation'),
    SubscribeURL: z.string().min(1).max(2_048),
    Token: z.string().min(1).max(2_048),
  }),
]);
export type SnsMessage = z.infer<typeof SnsMessageSchema>;

/** `sns.<region>.amazonaws.com`, and nothing that only ends like it. */
const SNS_HOST = /^sns\.[a-z]{2}(?:-[a-z]+)+-\d\.amazonaws\.com$/u;

/** The host a URL names, when it is an HTTPS URL to SNS; `null` otherwise. */
export function snsHostOf(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') {
    return null;
  }
  return SNS_HOST.test(url.hostname) ? url.hostname : null;
}

/** A signing certificate URL: an SNS host, and a `.pem` path. */
export function signingCertHost(raw: string): string | null {
  const host = snsHostOf(raw);
  if (host === null) return null;
  return new URL(raw).pathname.endsWith('.pem') ? host : null;
}

export function stringToSign(message: SnsMessage): string {
  const fields: [string, string | undefined][] =
    message.Type === 'Notification'
      ? [
          ['Message', message.Message],
          ['MessageId', message.MessageId],
          ['Subject', message.Subject],
          ['Timestamp', message.Timestamp],
          ['TopicArn', message.TopicArn],
          ['Type', message.Type],
        ]
      : [
          ['Message', message.Message],
          ['MessageId', message.MessageId],
          ['SubscribeURL', message.SubscribeURL],
          ['Timestamp', message.Timestamp],
          ['Token', message.Token],
          ['TopicArn', message.TopicArn],
          ['Type', message.Type],
        ];
  return fields
    .filter((field): field is [string, string] => field[1] !== undefined)
    .map(([name, value]) => `${name}\n${value}\n`)
    .join('');
}

/**
 * Whether `pem` — fetched from `host` — signed this message. The certificate
 * must be valid now and issued for `host`.
 */
export function signatureVerifies(
  message: SnsMessage,
  pem: string,
  host: string,
  now: Date = new Date(),
): boolean {
  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(pem);
  } catch {
    return false;
  }
  if (certificate.checkHost(host) === undefined) return false;
  if (Date.parse(certificate.validFrom) > now.getTime()) return false;
  if (Date.parse(certificate.validTo) < now.getTime()) return false;
  const verifier = createVerify(message.SignatureVersion === '1' ? 'RSA-SHA1' : 'RSA-SHA256');
  verifier.update(stringToSign(message), 'utf8');
  try {
    return verifier.verify(certificate.publicKey, message.Signature, 'base64');
  } catch {
    return false;
  }
}

/* ----------------------------------------------------- the SES payload */

/**
 * What SES puts in `Message`: either a feedback notification
 * (`notificationType`) or a configuration-set event (`eventType`). Only
 * bounces and complaints are read; delivery and send events are ignored.
 */
const SesRecipient = z.object({ emailAddress: z.string().min(3).max(320) });
export const SesFeedbackSchema = z.object({
  notificationType: z.string().optional(),
  eventType: z.string().optional(),
  bounce: z
    .object({
      bounceType: z.string(),
      bouncedRecipients: z.array(SesRecipient).max(100),
    })
    .optional(),
  complaint: z
    .object({
      complainedRecipients: z.array(SesRecipient).max(100),
    })
    .optional(),
});

export type SesOutcome =
  | { readonly kind: 'bounce'; readonly addresses: readonly string[] }
  | { readonly kind: 'complaint'; readonly addresses: readonly string[] }
  | { readonly kind: 'ignored'; readonly why: string };

/** A permanent bounce or a complaint, and whom it is about. */
export function sesOutcome(message: string): SesOutcome {
  let raw: unknown;
  try {
    raw = JSON.parse(message);
  } catch {
    return { kind: 'ignored', why: 'not_json' };
  }
  const parsed = SesFeedbackSchema.safeParse(raw);
  if (!parsed.success) return { kind: 'ignored', why: 'not_ses' };
  const type = parsed.data.notificationType ?? parsed.data.eventType;
  if (type === 'Bounce' && parsed.data.bounce !== undefined) {
    if (parsed.data.bounce.bounceType !== 'Permanent') return { kind: 'ignored', why: 'transient' };
    return {
      kind: 'bounce',
      addresses: parsed.data.bounce.bouncedRecipients.map((r) => r.emailAddress),
    };
  }
  if (type === 'Complaint' && parsed.data.complaint !== undefined) {
    return {
      kind: 'complaint',
      addresses: parsed.data.complaint.complainedRecipients.map((r) => r.emailAddress),
    };
  }
  return { kind: 'ignored', why: type ?? 'unknown' };
}
