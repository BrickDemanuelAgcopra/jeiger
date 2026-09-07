/* oxlint-disable no-await-in-loop -- both loops are sequential by necessity.
   Listing is a cursor: each page's `ContinuationToken` comes from the previous
   response, so there is nothing to parallelise. Deleting is chunked at S3's own
   1000-key ceiling, and firing every chunk at once is how a prefix with fifty
   thousand objects becomes a rate-limit error instead of a deletion. */
/**
 * Object storage: MinIO locally, S3-compatible in production (ADR-005).
 *
 * Two rules this service encodes, both from CLAUDE.md's media section:
 *
 *  - **Clients never touch a bucket directly.** Every read and every upload
 *    goes through a signed URL with a short expiry, so the API stays the point
 *    at which moderation state (MED-1) can refuse delivery.
 *  - **Expiries are bounded here, not by the caller.** A signed URL is a
 *    bearer token for the object; a caller that asks for a day gets an hour,
 *    because the difference between "convenient" and "leaked in a screenshot
 *    of a chat message" is the expiry.
 */

import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';

import { EnvService } from '../../env/env.service.js';
import { checkBucketVisibility } from './bucket-visibility.js';
import type { BucketKind, BucketVisibilityReport, StoredObject } from './storage.types.js';

/** Long enough for a slow mobile upload, short enough that a leaked URL expires. */
export const DEFAULT_SIGNED_URL_TTL_SECONDS = 300;

/** S3's own ceiling on `DeleteObjects`. Not a tuning knob. */
const DELETE_BATCH_SIZE = 1_000;
/** Hard ceiling. No caller may exceed it, whatever it asks for. */
export const MAX_SIGNED_URL_TTL_SECONDS = 3_600;

export interface SignedUploadOptions {
  /** Enforced by S3 on `PUT`, so a client cannot upload a different type. */
  readonly contentType: string;
  /** Enforced likewise, which is the outer bound on upload-size abuse. */
  readonly contentLength?: number;
  readonly expiresInSeconds?: number;
}

/** Object keys are built by the app; this rejects the shapes S3 would mis-handle. */
export function assertValidObjectKey(key: string): string {
  if (key.length === 0 || key.length > 1_024) {
    throw new Error('An object key must be between 1 and 1024 characters.');
  }
  if (key.startsWith('/') || key.includes('//') || key.includes('..')) {
    throw new Error(`"${key}" is not a valid object key.`);
  }
  return key;
}

@Injectable()
export class StorageService implements OnApplicationBootstrap {
  private readonly logger = new Logger(StorageService.name);
  readonly client: S3Client;
  private readonly buckets: Record<BucketKind, string>;
  private readonly cdnBaseUrl: string;

  constructor(env: EnvService) {
    this.buckets = {
      private: env.get('S3_BUCKET_PRIVATE'),
      public: env.get('S3_BUCKET_PUBLIC'),
    };
    this.cdnBaseUrl = env.get('CDN_BASE_URL').replace(/\/+$/u, '');

    const config: S3ClientConfig = {
      endpoint: env.get('S3_ENDPOINT'),
      region: env.get('S3_REGION'),
      credentials: {
        accessKeyId: env.get('S3_ACCESS_KEY_ID'),
        secretAccessKey: env.get('S3_SECRET_ACCESS_KEY'),
      },
      // MinIO addresses buckets by path; most managed S3 by subdomain.
      forcePathStyle: env.get('S3_FORCE_PATH_STYLE'),
      // Without this the SDK adds `x-amz-checksum-crc32` and
      // `x-amz-sdk-checksum-algorithm` to every presigned PUT, and both become
      // part of the signature — so the browser that uses the URL has to send a
      // matching CRC32 header it has no way to compute. `WHEN_REQUIRED` keeps
      // checksums for the operations that mandate them and leaves the ones we
      // hand to a client usable.
      requestChecksumCalculation: 'WHEN_REQUIRED',
    };
    this.client = new S3Client(config);
  }

  bucketFor(kind: BucketKind): string {
    return this.buckets[kind];
  }

  /** A URL that reads one object, valid for a bounded window. */
  async signedGetUrl(
    kind: BucketKind,
    key: string,
    expiresInSeconds = DEFAULT_SIGNED_URL_TTL_SECONDS,
  ): Promise<string> {
    // `async` so a rejected key comes back as a rejected promise. A method
    // typed `Promise<string>` that throws synchronously slips past a caller's
    // `.catch()` and surfaces somewhere unrelated.
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.bucketFor(kind), Key: assertValidObjectKey(key) }),
      { expiresIn: Math.min(expiresInSeconds, MAX_SIGNED_URL_TTL_SECONDS) },
    );
  }

  /**
   * A URL that uploads one object.
   *
   * `contentType` is added to `signableHeaders` explicitly: the presigner does
   * not sign it by default, and an upload URL issued for `image/webp` that
   * accepts `text/html` is a stored-XSS vector the moment the public bucket is
   * served through a CDN. `contentLength` the SDK signs on its own.
   *
   * Both are a bound on abuse, *not* the validation: MED-1 requires magic-byte
   * inspection server-side, because a declared `image/png` says nothing about
   * what the bytes are.
   */
  async signedPutUrl(kind: BucketKind, key: string, options: SignedUploadOptions): Promise<string> {
    return getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.bucketFor(kind),
        Key: assertValidObjectKey(key),
        ContentType: options.contentType,
        ...(options.contentLength === undefined ? {} : { ContentLength: options.contentLength }),
      }),
      {
        expiresIn: Math.min(
          options.expiresInSeconds ?? DEFAULT_SIGNED_URL_TTL_SECONDS,
          MAX_SIGNED_URL_TTL_SECONDS,
        ),
        signableHeaders: new Set(['content-type']),
      },
    );
  }

  /**
   * Write one object from the server (P12, `AUTH-6`).
   *
   * The signed-URL pair above is for *clients*; this is for the API and its
   * workers, which have the credential already and are producing bytes nobody
   * uploaded — a built data export, a generated thumbnail. Going through a
   * signed URL would mean the process signing a URL for itself and then making
   * an HTTP request to its own object store.
   */
  async putObject(
    kind: BucketKind,
    key: string,
    body: Buffer | string,
    contentType: string,
  ): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucketFor(kind),
        Key: assertValidObjectKey(key),
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  /**
   * Delete one object by its exact key.
   *
   * Separate from {@link deletePrefix} rather than "a prefix with one match":
   * `users/<id>/exports/a` is a prefix of `users/<id>/exports/ab`, so passing a
   * key where a prefix is expected quietly deletes more than was asked for the
   * first time two keys share an opening.
   */
  async deleteObject(kind: BucketKind, key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucketFor(kind),
        Key: assertValidObjectKey(key),
      }),
    );
  }

  /**
   * Every object under one prefix.
   *
   * Paginated by hand rather than with the SDK's paginator, because the two
   * callers want the whole list and a `for await` over a paginator hides the
   * `ContinuationToken` that a partial failure needs to resume from.
   */
  async listPrefix(kind: BucketKind, prefix: string): Promise<StoredObject[]> {
    const bucket = this.bucketFor(kind);
    const found: StoredObject[] = [];
    let continuationToken: string | undefined;

    do {
      const page = await this.client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          ...(continuationToken === undefined ? {} : { ContinuationToken: continuationToken }),
        }),
      );

      for (const object of page.Contents ?? []) {
        if (object.Key === undefined) continue;
        found.push({
          key: object.Key,
          sizeBytes: object.Size ?? 0,
          lastModified: object.LastModified ?? null,
        });
      }
      continuationToken = page.IsTruncated === true ? page.NextContinuationToken : undefined;
    } while (continuationToken !== undefined);

    return found;
  }

  /**
   * Delete everything under one prefix, and report how much was deleted.
   *
   * This is what PDD §15's "hard erasure across … object store" runs, so two
   * properties matter more than speed. It is **idempotent** — a prefix that is
   * already empty deletes nothing and succeeds, which is what lets a redelivered
   * job finish. And it **counts what it removed**, because the erasure receipt
   * in `admin_audit` has to be able to say so.
   *
   * `DeleteObjects` takes at most 1000 keys per call, so the listing is
   * consumed in chunks of that size.
   */
  async deletePrefix(kind: BucketKind, prefix: string): Promise<number> {
    const objects = await this.listPrefix(kind, prefix);
    if (objects.length === 0) return 0;

    const bucket = this.bucketFor(kind);
    for (let start = 0; start < objects.length; start += DELETE_BATCH_SIZE) {
      const batch = objects.slice(start, start + DELETE_BATCH_SIZE);
      await this.client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: batch.map((object) => ({ Key: object.key })), Quiet: true },
        }),
      );
    }
    return objects.length;
  }

  /** The CDN URL of an object in the public bucket. */
  publicUrl(key: string): string {
    return `${this.cdnBaseUrl}/${assertValidObjectKey(key)}`;
  }

  checkBucketVisibility(kind: BucketKind): Promise<BucketVisibilityReport> {
    return checkBucketVisibility(this.client, this.bucketFor(kind));
  }

  /**
   * Verifies at boot that the private bucket is not world-readable.
   *
   * A positive `public` is logged as an error rather than crashing the process:
   * refusing to boot would not close the hole, and would remove the very
   * service whose logs and alerts are how anyone finds out about it. The
   * deployment gate for this belongs in the infrastructure prompts (P37).
   */
  async onApplicationBootstrap(): Promise<void> {
    let report: BucketVisibilityReport;
    try {
      report = await this.checkBucketVisibility('private');
    } catch (error) {
      this.logger.warn(
        `Could not check the visibility of the private bucket: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return;
    }

    if (report.visibility === 'public') {
      this.logger.error(
        `SECURITY: bucket "${report.bucket}" is publicly readable (${report.reason}). ` +
          'It holds private media and must be made private immediately.',
      );
      return;
    }
    if (report.visibility === 'indeterminate') {
      this.logger.warn(
        `Could not confirm bucket "${report.bucket}" is private (${report.reason}).`,
      );
      return;
    }
    this.logger.log(`Bucket "${report.bucket}" is private (${report.reason})`);
  }
}
