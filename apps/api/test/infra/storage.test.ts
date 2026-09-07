/**
 * Object storage: key validation and the bucket-visibility check (ADR-005).
 *
 * The visibility check is the one worth testing hard. It guards against a
 * private media bucket that has quietly become world-readable, and its most
 * important property is that it never rounds an unknown answer down to "fine" —
 * MinIO implements only part of the bucket-policy API, and a check that passed
 * on a 501 would be worse than no check at all.
 */

import { describe, expect, it, vi } from 'vitest';

import { checkBucketVisibility } from '../../src/infra/storage/bucket-visibility.js';
import {
  assertValidObjectKey,
  DEFAULT_SIGNED_URL_TTL_SECONDS,
  MAX_SIGNED_URL_TTL_SECONDS,
} from '../../src/infra/storage/storage.service.js';
import type { S3Sender } from '../../src/infra/storage/storage.types.js';

/** An SDK error is recognised by `name`, so a fake only has to set that. */
function s3Error(name: string): Error {
  const error = new Error(name);
  error.name = name;
  return error;
}

function sender(...responses: (object | Error)[]): S3Sender {
  const send = vi.fn();
  for (const response of responses) {
    if (response instanceof Error) send.mockRejectedValueOnce(response);
    else send.mockResolvedValueOnce(response);
  }
  return { send };
}

describe('assertValidObjectKey', () => {
  it.each(['media/1.webp', 'a', 'profiles/2026/09/06/abc.avif'])('accepts %s', (key) => {
    expect(assertValidObjectKey(key)).toBe(key);
  });

  it.each(['', '/leading', 'double//slash', 'traversal/../etc'])('rejects %s', (key) => {
    expect(() => assertValidObjectKey(key)).toThrow();
  });

  it('rejects a key longer than S3 allows', () => {
    expect(() => assertValidObjectKey('a'.repeat(1_025))).toThrow(/between 1 and 1024/u);
  });
});

describe('signed URL expiry bounds', () => {
  it('caps the default well below the ceiling', () => {
    // A signed URL is a bearer token for the object; the difference between
    // convenient and leaked-in-a-screenshot is the expiry.
    expect(DEFAULT_SIGNED_URL_TTL_SECONDS).toBeLessThan(MAX_SIGNED_URL_TTL_SECONDS);
    expect(MAX_SIGNED_URL_TTL_SECONDS).toBeLessThanOrEqual(3_600);
  });
});

describe('checkBucketVisibility', () => {
  it('reports public when S3 says the policy is public', async () => {
    const report = await checkBucketVisibility(
      sender({ PolicyStatus: { IsPublic: true } }),
      'media-private',
    );

    expect(report).toMatchObject({ bucket: 'media-private', visibility: 'public' });
  });

  it('reports private when S3 says the policy is not public', async () => {
    const report = await checkBucketVisibility(sender({ PolicyStatus: { IsPublic: false } }), 'b');

    expect(report.visibility).toBe('private');
  });

  it('treats "no bucket policy" as private', async () => {
    const report = await checkBucketVisibility(sender(s3Error('NoSuchBucketPolicy')), 'b');

    expect(report).toMatchObject({ visibility: 'private', reason: 'The bucket has no policy' });
  });

  it('falls back to the public-access block when the policy API is not implemented', async () => {
    const report = await checkBucketVisibility(
      sender(s3Error('NotImplemented'), {
        PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true },
      }),
      'b',
    );

    expect(report.visibility).toBe('private');
  });

  it('is indeterminate when public access is only partly blocked', async () => {
    const report = await checkBucketVisibility(
      sender(s3Error('NotImplemented'), {
        PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: false },
      }),
      'b',
    );

    expect(report.visibility).toBe('indeterminate');
  });

  it('is indeterminate when neither call can answer — never "private" by default', async () => {
    // This is the case MinIO hits. Reporting it honestly is the whole point:
    // a silent pass here would mean nobody ever learns the check is inert.
    const report = await checkBucketVisibility(
      sender(s3Error('NotImplemented'), s3Error('NotImplemented')),
      'media-private',
    );

    expect(report).toMatchObject({ visibility: 'indeterminate' });
    expect(report.reason).toContain('NotImplemented');
  });

  it('is indeterminate on an unexpected error, without trying the fallback', async () => {
    const send = vi.fn().mockRejectedValue(s3Error('NetworkingError'));
    const report = await checkBucketVisibility({ send }, 'b');

    expect(report.visibility).toBe('indeterminate');
    // An error that is not "unsupported" says nothing about the bucket, so a
    // second call would only produce a second unrelated failure.
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('is indeterminate when the policy call answers without a verdict', async () => {
    const report = await checkBucketVisibility(sender({}, s3Error('AccessDenied')), 'b');

    expect(report.visibility).toBe('indeterminate');
  });
});
