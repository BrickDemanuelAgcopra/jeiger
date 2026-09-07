/**
 * Answers "is this bucket readable by the world?" without ever guessing.
 *
 * ADR-005 makes buckets private and delivery signed-URL-only, so a bucket that
 * has quietly become public is a data breach — every profile photo and every
 * ID document behind it. The check therefore has three outcomes, not two: a
 * `indeterminate` is reported as such rather than rounded down to "fine",
 * because MinIO implements only part of the bucket-policy API and a check that
 * silently passes on a 501 would be worse than no check at all.
 *
 * Two APIs, in order:
 *  1. `GetBucketPolicyStatus` — S3's own answer, and the authoritative one.
 *  2. `GetPublicAccessBlock` — a bucket that blocks public ACLs and policies
 *     cannot be public, which is a sound conclusion even where (1) is missing.
 */

import { GetBucketPolicyStatusCommand, GetPublicAccessBlockCommand } from '@aws-sdk/client-s3';

import type { BucketVisibilityReport, S3Sender } from './storage.types.js';

/** SDK error names meaning "this deployment does not implement that call". */
const UNSUPPORTED = new Set(['NotImplemented', 'MethodNotAllowed', 'AccessDenied']);
/** SDK error names meaning "the call worked; there is simply nothing configured". */
const ABSENT = new Set([
  'NoSuchBucketPolicy',
  'NoSuchPublicAccessBlockConfiguration',
  'NoSuchPublicAccessBlockConfigurationError',
]);

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : String(error);
}

interface PolicyStatusResponse {
  PolicyStatus?: { IsPublic?: boolean };
}

interface PublicAccessBlockResponse {
  PublicAccessBlockConfiguration?: {
    BlockPublicAcls?: boolean;
    BlockPublicPolicy?: boolean;
    IgnorePublicAcls?: boolean;
    RestrictPublicBuckets?: boolean;
  };
}

export async function checkBucketVisibility(
  sender: S3Sender,
  bucket: string,
): Promise<BucketVisibilityReport> {
  try {
    const response = (await sender.send(
      new GetBucketPolicyStatusCommand({ Bucket: bucket }),
    )) as PolicyStatusResponse;

    const isPublic = response.PolicyStatus?.IsPublic;
    if (isPublic === true) {
      return { bucket, visibility: 'public', reason: 'GetBucketPolicyStatus reported IsPublic' };
    }
    if (isPublic === false) {
      return {
        bucket,
        visibility: 'private',
        reason: 'GetBucketPolicyStatus reported the policy is not public',
      };
    }
  } catch (error) {
    const name = errorName(error);
    if (ABSENT.has(name)) {
      // No bucket policy at all is the strongest form of "not public by policy".
      return { bucket, visibility: 'private', reason: 'The bucket has no policy' };
    }
    if (!UNSUPPORTED.has(name)) {
      return { bucket, visibility: 'indeterminate', reason: `GetBucketPolicyStatus: ${name}` };
    }
    // Fall through to the public-access-block check.
  }

  try {
    const response = (await sender.send(
      new GetPublicAccessBlockCommand({ Bucket: bucket }),
    )) as PublicAccessBlockResponse;

    const config = response.PublicAccessBlockConfiguration;
    if (config?.BlockPublicPolicy === true && config.BlockPublicAcls === true) {
      return {
        bucket,
        visibility: 'private',
        reason: 'Public policies and ACLs are blocked on the bucket',
      };
    }
    return {
      bucket,
      visibility: 'indeterminate',
      reason: 'Public access is not fully blocked and the policy status is unavailable',
    };
  } catch (error) {
    return {
      bucket,
      visibility: 'indeterminate',
      reason: `GetPublicAccessBlock: ${errorName(error)}`,
    };
  }
}
