/**
 * SES bounces and complaints over Amazon SNS (TASK-174 · `NOT-3`; PRD §12
 * q1279). Signed by a made-up key and certificate (`support/sns-signing.ts`);
 * nothing here calls AWS.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  sesOutcome,
  signatureVerifies,
  signingCertHost,
  snsHostOf,
  SnsMessageSchema,
} from '../../../src/modules/notification/ses-events/sns-message.js';
import { SesEventsService } from '../../../src/modules/notification/ses-events/ses-events.service.js';
import type { SnsHttp } from '../../../src/modules/notification/ses-events/sns-http.js';
import type { SuppressionService } from '../../../src/modules/notification/suppression.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { RedisKeyValue } from '../../../src/infra/redis/redis.types.js';
import {
  sesFeedback,
  signedSnsMessage,
  SNS_TEST_CERT_URL,
  SNS_TEST_HOST,
  SNS_TEST_TOPIC,
  snsTestSigner,
  type SnsTestSigner,
} from '../../support/sns-signing.js';

const signer: SnsTestSigner = await snsTestSigner();
const stranger: SnsTestSigner = await snsTestSigner('sns.evil.example.com');
/** Our key, issued for another host: wrong only in what it names. */
const misnamed: SnsTestSigner = await snsTestSigner('sns.eu-west-1.amazonaws.com', signer);

function notification(message: string, id = 'm-1'): Record<string, string> {
  return signedSnsMessage(signer, {
    Type: 'Notification',
    MessageId: id,
    TopicArn: SNS_TEST_TOPIC,
    Message: message,
    Timestamp: '2026-10-24T10:00:00.000Z',
  });
}

describe('the SNS rules', () => {
  it('accepts only HTTPS on sns.<region>.amazonaws.com, and a .pem for a certificate', () => {
    expect(snsHostOf('https://sns.us-east-2.amazonaws.com/x')).toBe('sns.us-east-2.amazonaws.com');
    expect(snsHostOf('https://sns.us-gov-west-1.amazonaws.com/x')).toBe(
      'sns.us-gov-west-1.amazonaws.com',
    );
    for (const bad of [
      'http://sns.us-east-2.amazonaws.com/x',
      'https://sns.us-east-2.amazonaws.com.evil.com/x',
      'https://evil.com/sns.us-east-2.amazonaws.com',
      'https://sns.us-east-2.amazonaws.com:8443/x',
      'https://user@sns.us-east-2.amazonaws.com/x',
      'https://s3.us-east-2.amazonaws.com/x',
      'not a url',
    ]) {
      expect(snsHostOf(bad), bad).toBeNull();
    }
    expect(signingCertHost(SNS_TEST_CERT_URL)).toBe(SNS_TEST_HOST);
    expect(signingCertHost('https://sns.us-east-2.amazonaws.com/cert.txt')).toBeNull();
  });

  it('verifies versions 1 and 2, and nothing tampered, mis-hosted or unsigned by the key', () => {
    const v2 = SnsMessageSchema.parse(notification('{}'));
    expect(signatureVerifies(v2, signer.pem, SNS_TEST_HOST)).toBe(true);

    const v1 = SnsMessageSchema.parse(
      signedSnsMessage(
        signer,
        {
          Type: 'Notification',
          MessageId: 'm-v1',
          TopicArn: SNS_TEST_TOPIC,
          Subject: 'Amazon SES Email Event Notification',
          Message: '{}',
          Timestamp: '2026-10-24T10:00:00.000Z',
        },
        '1',
      ),
    );
    expect(signatureVerifies(v1, signer.pem, SNS_TEST_HOST)).toBe(true);

    expect(signatureVerifies({ ...v2, Message: '{"x":1}' }, signer.pem, SNS_TEST_HOST)).toBe(false);
    expect(
      signatureVerifies(
        { ...v2, TopicArn: 'arn:aws:sns:us-east-2:1:other' },
        signer.pem,
        SNS_TEST_HOST,
      ),
    ).toBe(false);
    // A certificate issued for another host does not speak for this one, even over the right key.
    expect(signatureVerifies(v2, misnamed.pem, SNS_TEST_HOST)).toBe(false);
    expect(signatureVerifies(v2, misnamed.pem, 'sns.eu-west-1.amazonaws.com')).toBe(true);
    expect(signatureVerifies(v2, stranger.pem, SNS_TEST_HOST)).toBe(false);
    // The right host, the wrong key.
    expect(signatureVerifies(v2, stranger.pem, 'sns.evil.example.com')).toBe(false);
    expect(signatureVerifies(v2, 'not a certificate', SNS_TEST_HOST)).toBe(false);
  });

  it('refuses a signature version it does not know', () => {
    const message = { ...notification('{}'), SignatureVersion: '3' };
    expect(SnsMessageSchema.safeParse(message).success).toBe(false);
  });

  it('reads permanent bounces and complaints, and ignores the rest', () => {
    expect(sesOutcome(sesFeedback('Bounce', ['a@example.com']))).toEqual({
      kind: 'bounce',
      addresses: ['a@example.com'],
    });
    expect(sesOutcome(sesFeedback('Bounce', ['a@example.com'], 'Transient'))).toEqual({
      kind: 'ignored',
      why: 'transient',
    });
    expect(sesOutcome(sesFeedback('Complaint', ['b@example.com']))).toEqual({
      kind: 'complaint',
      addresses: ['b@example.com'],
    });
    expect(sesOutcome(JSON.stringify({ eventType: 'Delivery' })).kind).toBe('ignored');
    expect(sesOutcome('not json').kind).toBe('ignored');
  });
});

describe('SesEventsService', () => {
  const suppress = vi.fn();
  const certificate = vi.fn();
  const confirm = vi.fn();
  const keys = new Map<string, string>();
  let topics: string[] = [SNS_TEST_TOPIC];

  const service = new SesEventsService(
    { get: async () => topics } as unknown as ConfigStore,
    { suppress } as unknown as SuppressionService,
    { certificate, confirm } satisfies SnsHttp,
    {
      get: async (key: string) => keys.get(key) ?? null,
      set: async (key: string, value: string, _ex: 'EX', _s: number, nx?: 'NX') => {
        if (nx === 'NX' && keys.has(key)) return null;
        keys.set(key, value);
        return 'OK';
      },
      del: async (key: string) => (keys.delete(key) ? 1 : 0),
    } satisfies RedisKeyValue,
  );

  beforeEach(() => {
    suppress.mockReset();
    certificate.mockReset();
    certificate.mockResolvedValue(signer.pem);
    confirm.mockReset();
    keys.clear();
    topics = [SNS_TEST_TOPIC];
  });

  it('suppresses each permanently bounced address, once per message', async () => {
    const body = JSON.stringify(
      notification(sesFeedback('Bounce', ['a@example.com', 'b@example.com'])),
    );
    expect(await service.handle(body)).toEqual({ kind: 'suppressed', reason: 'bounce', count: 2 });
    expect(suppress.mock.calls.map(([input]) => [input.address, input.reason])).toEqual([
      ['a@example.com', 'bounce'],
      ['b@example.com', 'bounce'],
    ]);
    expect(await service.handle(body)).toEqual({ kind: 'duplicate' });
    expect(suppress).toHaveBeenCalledTimes(2);
  });

  it('suppresses a complainant as a complaint', async () => {
    await service.handle(JSON.stringify(notification(sesFeedback('Complaint', ['c@example.com']))));
    expect(suppress).toHaveBeenCalledWith({
      channel: 'email',
      address: 'c@example.com',
      reason: 'complaint',
    });
  });

  it('refuses every message while no topic is configured, before fetching anything', async () => {
    topics = [];
    const body = JSON.stringify(notification(sesFeedback('Bounce', ['a@example.com'])));
    expect(await service.handle(body)).toEqual({ kind: 'rejected', why: 'unexpected_topic' });
    expect(certificate).not.toHaveBeenCalled();
    expect(suppress).not.toHaveBeenCalled();
  });

  it('refuses a forged signature and a certificate from anywhere but SNS', async () => {
    const forged = {
      ...notification(sesFeedback('Bounce', ['a@example.com'])),
      Message: sesFeedback('Bounce', ['victim@example.com']),
    };
    expect(await service.handle(JSON.stringify(forged))).toEqual({
      kind: 'rejected',
      why: 'bad_signature',
    });

    const elsewhere = {
      ...notification('{}'),
      SigningCertURL: 'https://evil.example.com/cert.pem',
    };
    expect(await service.handle(JSON.stringify(elsewhere))).toEqual({
      kind: 'rejected',
      why: 'bad_certificate_url',
    });
    expect(certificate).toHaveBeenCalledTimes(1);
    expect(suppress).not.toHaveBeenCalled();
  });

  it('confirms a subscription for an expected topic, only on an SNS host', async () => {
    const subscription = (url: string): string =>
      JSON.stringify(
        signedSnsMessage(signer, {
          Type: 'SubscriptionConfirmation',
          MessageId: `s-${url.length}`,
          TopicArn: SNS_TEST_TOPIC,
          Message: 'You have chosen to subscribe…',
          SubscribeURL: url,
          Token: 'token-1',
          Timestamp: '2026-10-24T10:00:00.000Z',
        }),
      );
    const good = `https://${SNS_TEST_HOST}/?Action=ConfirmSubscription&TopicArn=x&Token=token-1`;
    expect(await service.handle(subscription(good))).toEqual({ kind: 'confirmed' });
    expect(confirm).toHaveBeenCalledWith(good);

    confirm.mockReset();
    expect(await service.handle(subscription('https://evil.example.com/confirm'))).toEqual({
      kind: 'rejected',
      why: 'bad_subscribe_url',
    });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('hands a failure back so SNS retries, and does not count the message as handled', async () => {
    suppress.mockRejectedValueOnce(new Error('database down'));
    const body = JSON.stringify(notification(sesFeedback('Bounce', ['a@example.com']), 'm-retry'));
    await expect(service.handle(body)).rejects.toThrow('database down');
    expect(await service.handle(body)).toEqual({ kind: 'suppressed', reason: 'bounce', count: 1 });
  });

  it('refuses what is not an SNS message', async () => {
    expect(await service.handle('{"hello":"world"}')).toEqual({ kind: 'rejected', why: 'not_sns' });
    expect(await service.handle('<xml/>')).toEqual({ kind: 'rejected', why: 'not_sns' });
  });
});
