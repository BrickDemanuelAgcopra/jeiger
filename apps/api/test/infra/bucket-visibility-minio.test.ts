/**
 * The bucket-visibility check against the MinIO the data plane runs (TASK-108m).
 *
 * Every staging pod logged `Could not confirm bucket "media-private" is private
 * (GetBucketPolicyStatus: Unknown)`. The capture beside this file is what the
 * pinned MinIO actually answers, byte for byte, replayed here through a real
 * `S3Client` so the SDK's own parsing is under test too — it is the SDK that
 * names a body-less 403 `Unknown`. Four facts in it decide the design:
 *
 *  - the app's credential as staging holds it today (`appUser`: list and object
 *    actions only) is refused `?policyStatus` (403, empty body) and `?policy`
 *    (403 AccessDenied), and `?publicAccessBlock` is not implemented (501);
 *  - an anonymous GET of a missing key in media-private is 403 AccessDenied,
 *    which proves anonymous *listing* refused and nothing about reads — on S3 a
 *    GetObject-only public bucket answers the same. (This MinIO happens to
 *    answer that bucket 404 NoSuchKey, `anonymous.publicGetOnly`; the check
 *    does not lean on a vendor's leniency.)
 *  - with provision.sh's metadata grant (`appUserGranted`, PRD §12 q1217),
 *    `?policy` decides exactly: NoSuchBucketPolicy for media-private, the
 *    policy itself for both public variants;
 *  - `?policyStatus` says `<IsPublic>FALSE</IsPublic>` even for a bucket whose
 *    policy lets anyone read, so "not public" from it is never believed.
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
  readonly appUserPublicGetOnly: PolicyCalls;
  readonly appUserGranted: Record<'private' | 'publicDownload' | 'publicGetOnly', PolicyCalls>;
  readonly rootPrivate: PolicyCalls;
  readonly rootPublic: PolicyCalls;
  readonly anonymous: Record<'private' | 'public' | 'publicGetOnly', CapturedResponse>;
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
  it('does not call media-private private from an anonymous 403 with the credential staging holds today', async () => {
    const reader = anonymously(capture.anonymous.private);

    const report = await checkBucketVisibility(replaying(capture.appUser), 'media-private', reader);

    expect(report).toEqual({
      bucket: 'media-private',
      visibility: 'indeterminate',
      reason:
        'GetBucketPolicyStatus: Unknown (HTTP 403); GetBucketPolicy: AccessDenied (HTTP 403); ' +
        'GetPublicAccessBlock: NotImplemented (HTTP 501); Anonymous read: anonymous listing ' +
        'refused; object reads unproven (HTTP 403 AccessDenied)',
    });
    // The probe asks for a key nobody wrote, under its own prefix.
    expect(reader).toHaveBeenCalledWith(
      'media-private',
      expect.stringMatching(/^jeiger-visibility-probe\/[0-9a-f-]{36}$/u),
    );
  });

  it.each([
    ['download', 'public'],
    ['GetObject-only', 'publicGetOnly'],
  ] as const)(
    'reports a %s public bucket as public with the credential staging holds today',
    async (_, variant) => {
      const report = await checkBucketVisibility(
        replaying(variant === 'public' ? capture.appUser : capture.appUserPublicGetOnly),
        'media-public',
        anonymously(capture.anonymous[variant]),
      );

      expect(report).toMatchObject({
        visibility: 'public',
        reason: 'An anonymous read was let in (HTTP 404 NoSuchKey)',
      });
    },
  );

  it('names every refusal when no anonymous read is possible — never "private" by default', async () => {
    const report = await checkBucketVisibility(replaying(capture.appUser), 'media-private');

    expect(report.visibility).toBe('indeterminate');
    expect(report.reason).toBe(
      'GetBucketPolicyStatus: Unknown (HTTP 403); GetBucketPolicy: AccessDenied (HTTP 403); ' +
        'GetPublicAccessBlock: NotImplemented (HTTP 501)',
    );
  });

  it('proves media-private private from "no bucket policy" with the q1217 grant', async () => {
    const reader = anonymously(capture.anonymous.public);

    const report = await checkBucketVisibility(
      replaying(capture.appUserGranted.private),
      'media-private',
      reader,
    );

    expect(report).toEqual({
      bucket: 'media-private',
      visibility: 'private',
      reason: 'The bucket has no policy',
    });
    expect(reader).not.toHaveBeenCalled();
  });

  it.each(['publicDownload', 'publicGetOnly'] as const)(
    'reads %s as public from its policy with the q1217 grant, whatever the world says',
    async (variant) => {
      const reader = anonymously(capture.anonymous.private);

      const report = await checkBucketVisibility(
        replaying(capture.appUserGranted[variant]),
        'media-public',
        reader,
      );

      expect(report).toMatchObject({
        visibility: 'public',
        reason: 'The bucket policy allows anyone to read',
      });
      expect(reader).not.toHaveBeenCalled();
    },
  );

  it('reports private from "no bucket policy" when root may read policies', async () => {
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
    // The capture's whole point: MinIO said FALSE for these buckets.
    expect(capture.rootPublic.policyStatus.body).toContain('<IsPublic>FALSE</IsPublic>');
    expect(capture.appUserGranted.publicGetOnly.policyStatus.body).toContain(
      '<IsPublic>FALSE</IsPublic>',
    );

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
