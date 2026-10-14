/**
 * Object storage: key validation and the bucket-visibility check (ADR-005).
 *
 * The visibility check is the one worth testing hard. It guards against a
 * private media bucket that has quietly become world-readable, and its most
 * important property is that it never rounds an unknown answer down to "fine" —
 * MinIO implements only part of the bucket-policy API, and a check that passed
 * on a 501 would be worse than no check at all.
 */

import { randomUUID } from 'node:crypto';
import { ReadStream } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { checkBucketVisibility } from '../../src/infra/storage/bucket-visibility.js';
import {
  assertValidObjectKey,
  DEFAULT_SIGNED_URL_TTL_SECONDS,
  MAX_SIGNED_URL_TTL_SECONDS,
  StorageService,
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

  it('reports private when the status is not public and the policy grants nobody', async () => {
    const policy = JSON.stringify({
      Statement: [
        {
          Effect: 'Allow',
          Principal: { AWS: 'arn:aws:iam::123456789012:root' },
          Action: 's3:GetObject',
          Resource: 'arn:aws:s3:::b/*',
        },
      ],
    });
    const report = await checkBucketVisibility(
      sender({ PolicyStatus: { IsPublic: false } }, { Policy: policy }),
      'b',
    );

    expect(report).toMatchObject({
      visibility: 'private',
      reason: 'The bucket policy grants nothing to anyone',
    });
  });

  it('does not take "not public" from the status alone (MinIO says it of public buckets)', async () => {
    const report = await checkBucketVisibility(
      sender(
        { PolicyStatus: { IsPublic: false } },
        s3Error('AccessDenied'),
        s3Error('NotImplemented'),
      ),
      'b',
    );

    expect(report.visibility).toBe('indeterminate');
  });

  it.each([
    ['"*"', '*'],
    ['{ AWS: "*" }', { AWS: '*' }],
    ['{ AWS: ["*"] }', { AWS: ['*'] }],
  ])('reports public for an unconditional Allow to %s', async (_label, principal) => {
    const policy = JSON.stringify({
      Statement: { Effect: 'Allow', Principal: principal, Action: 's3:GetObject' },
    });
    const report = await checkBucketVisibility(
      sender({ PolicyStatus: { IsPublic: false } }, { Policy: policy }),
      'b',
    );

    expect(report.visibility).toBe('public');
  });

  it('leaves a conditional grant to anyone to the later checks', async () => {
    const policy = JSON.stringify({
      Statement: [
        {
          Effect: 'Allow',
          Principal: '*',
          Action: 's3:GetObject',
          Condition: { StringEquals: { 'aws:SourceVpce': 'vpce-1' } },
        },
      ],
    });
    const read = vi.fn().mockResolvedValue({ status: 403, body: '<Code>AccessDenied</Code>' });
    const report = await checkBucketVisibility(
      sender(s3Error('NotImplemented'), { Policy: policy }, s3Error('NotImplemented')),
      'b',
      read,
    );

    // A 403 on a missing key proves only that anonymous listing is refused.
    expect(report).toEqual({
      bucket: 'b',
      visibility: 'indeterminate',
      reason:
        'GetBucketPolicyStatus: NotImplemented; GetBucketPolicy: a conditional grant to anyone; ' +
        'GetPublicAccessBlock: NotImplemented; Anonymous read: anonymous listing refused; ' +
        'object reads unproven (HTTP 403 AccessDenied)',
    });
    expect(read).toHaveBeenCalledOnce();
  });

  it('is indeterminate on a policy it cannot read', async () => {
    const report = await checkBucketVisibility(
      sender(s3Error('NotImplemented'), { Policy: 'not json' }, s3Error('NotImplemented')),
      'b',
    );

    expect(report.visibility).toBe('indeterminate');
    expect(report.reason).toContain('GetBucketPolicy: unreadable');
  });

  it('treats "no bucket policy" as private', async () => {
    const report = await checkBucketVisibility(sender(s3Error('NoSuchBucketPolicy')), 'b');

    expect(report).toMatchObject({ visibility: 'private', reason: 'The bucket has no policy' });
  });

  it('falls back to the public-access block when the policy API is not implemented', async () => {
    const report = await checkBucketVisibility(
      sender(s3Error('NotImplemented'), s3Error('NotImplemented'), {
        PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true },
      }),
      'b',
    );

    expect(report.visibility).toBe('private');
  });

  it('is indeterminate when public access is only partly blocked', async () => {
    const report = await checkBucketVisibility(
      sender(s3Error('NotImplemented'), s3Error('NotImplemented'), {
        PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: false },
      }),
      'b',
    );

    expect(report.visibility).toBe('indeterminate');
  });

  it('is indeterminate when no call can answer — never "private" by default', async () => {
    // Reporting it honestly is the whole point: a silent pass here would mean
    // nobody ever learns the check is inert.
    const report = await checkBucketVisibility(
      sender(s3Error('NotImplemented'), s3Error('NotImplemented'), s3Error('NotImplemented')),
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

  it('does not move on from an error the store did not refuse, by HTTP status either', async () => {
    const error = Object.assign(s3Error('Unknown'), { $metadata: { httpStatusCode: 500 } });
    const send = vi.fn().mockRejectedValue(error);
    const read = vi.fn();

    const report = await checkBucketVisibility({ send }, 'b', read);

    expect(report).toMatchObject({
      visibility: 'indeterminate',
      reason: 'GetBucketPolicyStatus: Unknown (HTTP 500)',
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: 301, body: '<Code>PermanentRedirect</Code>' }, 'indeterminate'],
    [{ status: 404, body: '<Code>NoSuchBucket</Code>' }, 'indeterminate'],
    [{ status: 403, body: '' }, 'indeterminate'],
    // What a GetObject-only public bucket answers for a missing key (TASK-108m).
    [{ status: 403, body: '<Code>AccessDenied</Code>' }, 'indeterminate'],
    [{ status: 404, body: '<Code>NoSuchKey</Code>' }, 'public'],
    [{ status: 200, body: '' }, 'public'],
  ] as const)('reads an anonymous answer of %o as %s', async (answer, visibility) => {
    const report = await checkBucketVisibility(
      sender(s3Error('NotImplemented'), s3Error('NotImplemented'), s3Error('NotImplemented')),
      'b',
      vi.fn().mockResolvedValue(answer),
    );

    expect(report.visibility).toBe(visibility);
  });

  it('is indeterminate when the anonymous read itself fails', async () => {
    const report = await checkBucketVisibility(
      sender(s3Error('NotImplemented'), s3Error('NotImplemented'), s3Error('NotImplemented')),
      'b',
      vi.fn().mockRejectedValue(s3Error('TimeoutError')),
    );

    expect(report).toMatchObject({ visibility: 'indeterminate' });
    expect(report.reason).toContain('Anonymous read: TimeoutError');
  });
});

/*
 * ---------------------------------------------------------------------------
 * Server-side objects (P12, `AUTH-6`)
 * ---------------------------------------------------------------------------
 */

/**
 * A `StorageService` over a scripted sender.
 *
 * `EnvService` is faked down to the six keys the constructor reads, and the AWS
 * client is replaced after construction — the client's own configuration is
 * exercised by the integration suite against a real MinIO, and what these tests
 * are for is the pagination and the batching this codebase wrote.
 */
function storageOver(send: ReturnType<typeof vi.fn>): StorageService {
  const values: Record<string, unknown> = {
    S3_BUCKET_PRIVATE: 'private-bucket',
    S3_BUCKET_PUBLIC: 'public-bucket',
    CDN_BASE_URL: 'https://cdn.example/',
    S3_ENDPOINT: 'http://localhost:9000',
    S3_REGION: 'us-east-1',
    S3_ACCESS_KEY_ID: 'k',
    S3_SECRET_ACCESS_KEY: 's',
    S3_FORCE_PATH_STYLE: true,
  };
  const service = new StorageService({
    get: (key: string) => values[key],
  } as never);

  Object.defineProperty(service, 'client', { value: { send }, configurable: true });
  return service;
}

/** The `input` of the nth command the fake sender was handed. */
function commandInput(send: ReturnType<typeof vi.fn>, index: number): Record<string, unknown> {
  const command = send.mock.calls.at(index)?.[0] as { input?: Record<string, unknown> } | undefined;
  if (command?.input === undefined) throw new Error(`no command at index ${String(index)}`);
  return command.input;
}

/** What `ListObjectsV2` answers with, in the SDK's shape. */
const listing = (keys: string[], next?: string) => ({
  Contents: keys.map((Key) => ({ Key, Size: 10, LastModified: new Date('2026-09-07') })),
  IsTruncated: next !== undefined,
  NextContinuationToken: next,
});

describe('server-side object writes and deletes (AUTH-6)', () => {
  it('writes an object with its content type', async () => {
    const send = vi.fn(async (_command: unknown) => ({}));
    await storageOver(send).putObject(
      'private',
      'users/1/exports/a.json',
      'body',
      'application/json',
    );

    expect(commandInput(send, 0)).toMatchObject({
      Bucket: 'private-bucket',
      Key: 'users/1/exports/a.json',
      ContentType: 'application/json',
    });
  });

  it('refuses a key S3 would mis-handle, before it reaches the network', async () => {
    const send = vi.fn(async (_command: unknown) => ({}));
    await expect(
      storageOver(send).putObject('private', '../escape', 'body', 'text/plain'),
    ).rejects.toThrow(/not a valid object key/u);
    expect(send).not.toHaveBeenCalled();
  });

  it('streams a local file rather than buffering it (MED-1)', async () => {
    const send = vi.fn(async (_command: unknown) => ({}));
    const path = join(tmpdir(), `jeiger-storage-${randomUUID()}.bin`);
    await writeFile(path, Buffer.from('an uploaded video stands in for 512 MB'));

    try {
      await storageOver(send).putObjectFromFile(
        'private',
        'media/a/b/c/original.mp4',
        path,
        'video/mp4',
        38,
      );
    } finally {
      await rm(path, { force: true });
    }

    const input = commandInput(send, 0);
    expect(input).toMatchObject({
      Bucket: 'private-bucket',
      Key: 'media/a/b/c/original.mp4',
      ContentType: 'video/mp4',
      // Explicit, because it must be: the SDK cannot measure a stream, and a
      // PutObject with an unknown length falls back to chunked transfer, which
      // several S3-compatible implementations reject.
      ContentLength: 38,
    });
    expect(input['Body']).toBeInstanceOf(ReadStream);
  });

  it('copies server-side, under an encoded CopySource (MED-1)', async () => {
    const send = vi.fn(async (_command: unknown) => ({}));

    await storageOver(send).copyObject(
      { kind: 'private', key: 'media/a/b/c/thumb.webp' },
      { kind: 'public', key: 'media/a/b/c/thumb.webp' },
      'image/webp',
    );

    // The bytes never come back to this process: a 2 MB photo promoted by a
    // round trip would be 4 MB of transfer and a buffer, per variant.
    expect(commandInput(send, 0)).toMatchObject({
      Bucket: 'public-bucket',
      Key: 'media/a/b/c/thumb.webp',
      CopySource: 'private-bucket/media/a/b/c/thumb.webp',
      ContentType: 'image/webp',
      // Without REPLACE, S3 keeps the source object's content type and ignores
      // the one just passed.
      MetadataDirective: 'REPLACE',
    });
  });

  it('leaves the content type alone when the caller does not supply one', async () => {
    const send = vi.fn(async (_command: unknown) => ({}));

    await storageOver(send).copyObject(
      { kind: 'private', key: 'a/b' },
      { kind: 'private', key: 'a/c' },
    );

    expect(commandInput(send, 0)).not.toHaveProperty('MetadataDirective');
  });

  it('refuses to download an object the store answered with no body', async () => {
    const send = vi.fn(async (_command: unknown) => ({}));

    await expect(
      storageOver(send).getObjectToFile('private', 'media/a/b/c/original.mp4', 'ignored'),
    ).rejects.toThrow(/returned no body/u);
  });

  it('follows the listing cursor to the end', async () => {
    // Each page's `ContinuationToken` comes from the previous response, so the
    // pagination is sequential by necessity — and a caller that stopped at the
    // first page would erase a prefix only partly.
    const send = vi
      .fn()
      .mockResolvedValueOnce(listing(['a', 'b'], 'more'))
      .mockResolvedValueOnce(listing(['c']));

    const found = await storageOver(send).listPrefix('private', 'users/1/');
    expect(found.map((object) => object.key)).toEqual(['a', 'b', 'c']);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('skips an entry the listing returned without a key', async () => {
    const send = vi.fn().mockResolvedValueOnce({ Contents: [{ Size: 1 }], IsTruncated: false });
    expect(await storageOver(send).listPrefix('private', 'users/1/')).toEqual([]);
  });

  it('deletes a prefix in S3-sized batches and reports the count', async () => {
    const keys = Array.from({ length: 1_500 }, (_value, index) => `users/1/${String(index)}`);
    const send = vi.fn().mockResolvedValueOnce(listing(keys)).mockResolvedValue({});

    // `DeleteObjects` takes at most 1000 keys; firing every chunk at once is how
    // a large prefix becomes a rate-limit error instead of a deletion.
    expect(await storageOver(send).deletePrefix('private', 'users/1/')).toBe(1_500);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('is a no-op on a prefix that is already empty', async () => {
    const send = vi.fn().mockResolvedValueOnce(listing([]));
    // Idempotent, which is what lets a redelivered erasure job finish.
    expect(await storageOver(send).deletePrefix('private', 'users/1/')).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('deletes one object by its exact key, not as a prefix', async () => {
    const send = vi.fn(async (_command: unknown) => ({}));
    await storageOver(send).deleteObject('private', 'users/1/exports/a.json');

    // `…/a` is a prefix of `…/ab`; passing a key where a prefix is expected
    // quietly deletes more than was asked for.
    expect(commandInput(send, 0)).toEqual({
      Bucket: 'private-bucket',
      Key: 'users/1/exports/a.json',
    });
  });
});
