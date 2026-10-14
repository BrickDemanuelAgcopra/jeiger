/**
 * The bucket-visibility check against the MinIO the data plane runs (TASK-108m).
 *
 * Every staging pod logged `Could not confirm bucket "media-private" is private
 * (GetBucketPolicyStatus: Unknown)`. The capture beside this file is what the
 * pinned MinIO actually answers, byte for byte, replayed here through a real
 * `S3Client` so the SDK's own parsing is under test too — it is the SDK that
 * names a body-less 403 `Unknown`. Two facts in it decide the design:
 *
 *  - the app's own credential (provision.sh's `jeiger-media`) is refused
 *    `?policyStatus` (403, empty body) and `?policy` (403 AccessDenied), and
 *    `?publicAccessBlock` is not implemented (501), so no policy API can prove
 *    the bucket private — only the world's own answer can;
 *  - with a credential that may read them, `?policyStatus` says
 *    `<IsPublic>FALSE</IsPublic>` even for a bucket whose policy lets anyone
 *    read, so "not public" from it is never believed on its own.
 */

import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';

import { S3Client } from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';

import { checkBucketVisibility } from '../../src/infra/storage/bucket-visibility.js';
import type { AnonymousReader } from '../../src/infra/storage/storage.types.js';

interface CapturedResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}

type PolicyCalls = Record<'policyStatus' | 'policy' | 'publicAccessBlock', CapturedResponse>;

interface Capture {
  readonly appUser: PolicyCalls;
  readonly rootPrivate: PolicyCalls;
  readonly rootPublic: PolicyCalls;
  readonly anonymous: Record<'private' | 'public', CapturedResponse>;
}

const capture = JSON.parse(
  readFileSync(new URL('minio-bucket-visibility.capture.json', import.meta.url), 'utf8'),
) as Capture;

/** A real S3 client whose wire is the capture: each call gets MinIO's recorded answer. */
function replaying(calls: PolicyCalls): S3Client {
  const handle = vi.fn((request: { query?: Record<string, unknown> }) => {
    const subresource = Object.keys(request.query ?? {}).find(
      (key): key is keyof PolicyCalls => key in calls,
    );
    if (subresource === undefined) {
      throw new Error(`No captured answer for ${JSON.stringify(request.query)}`);
    }
    const captured = calls[subresource];
    return Promise.resolve({
      response: {
        statusCode: captured.status,
        headers: { ...captured.headers },
        body: Readable.from([Buffer.from(captured.body, 'utf8')]),
      },
    });
  });
  return new S3Client({
    endpoint: 'http://minio.test:9000',
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: 'replay', secretAccessKey: 'replay-secret' },
    requestHandler: { handle },
  });
}

function anonymously(answer: CapturedResponse): AnonymousReader {
  return vi.fn(() => Promise.resolve({ status: answer.status, body: answer.body }));
}

describe('checkBucketVisibility on the pinned MinIO (TASK-108m capture)', () => {
  it('reports a private bucket as private with the app credential, from the anonymous read', async () => {
    const reader = anonymously(capture.anonymous.private);

    const report = await checkBucketVisibility(replaying(capture.appUser), 'media-private', reader);

    expect(report).toEqual({
      bucket: 'media-private',
      visibility: 'private',
      reason: 'An anonymous read was refused (HTTP 403 AccessDenied)',
    });
    // The probe asks for a key nobody wrote, under its own prefix.
    expect(reader).toHaveBeenCalledWith(
      'media-private',
      expect.stringMatching(/^jeiger-visibility-probe\/[0-9a-f-]{36}$/u),
    );
  });

  it('reports a public bucket as public with the app credential', async () => {
    const report = await checkBucketVisibility(
      replaying(capture.appUser),
      'media-private',
      anonymously(capture.anonymous.public),
    );

    expect(report).toMatchObject({
      visibility: 'public',
      reason: 'An anonymous read was let in (HTTP 404 NoSuchKey)',
    });
  });

  it('names every refusal when no anonymous read is possible — never "private" by default', async () => {
    const report = await checkBucketVisibility(replaying(capture.appUser), 'media-private');

    expect(report.visibility).toBe('indeterminate');
    expect(report.reason).toBe(
      'GetBucketPolicyStatus: Unknown (HTTP 403); GetBucketPolicy: AccessDenied (HTTP 403); ' +
        'GetPublicAccessBlock: NotImplemented (HTTP 501)',
    );
  });

  it('reports private from "no bucket policy" when the credential may read policies', async () => {
    const reader = anonymously(capture.anonymous.public);

    const report = await checkBucketVisibility(
      replaying(capture.rootPrivate),
      'media-private',
      reader,
    );

    expect(report).toMatchObject({ visibility: 'private', reason: 'The bucket has no policy' });
    expect(reader).not.toHaveBeenCalled();
  });

  it('does not believe IsPublic FALSE: a public policy is public', async () => {
    // The capture's whole point: MinIO said FALSE for this bucket.
    expect(capture.rootPublic.policyStatus.body).toContain('<IsPublic>FALSE</IsPublic>');

    const report = await checkBucketVisibility(
      replaying(capture.rootPublic),
      'media-public',
      anonymously(capture.anonymous.private),
    );

    expect(report).toMatchObject({
      visibility: 'public',
      reason: 'The bucket policy allows anyone to read',
    });
  });
});
