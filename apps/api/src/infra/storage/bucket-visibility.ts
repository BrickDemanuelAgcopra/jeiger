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
 * Four answers, in order, each asked only when the one before could not decide:
 *  1. `GetBucketPolicyStatus` — believed when it says public. Its "not public"
 *     is not believed on its own: the MinIO the data plane runs answers
 *     `<IsPublic>FALSE</IsPublic>` for a bucket whose policy lets anyone read
 *     (TASK-108m capture), and refuses the app's own credential with a bare 403.
 *  2. `GetBucketPolicy` — no policy is private; an unconditional `Allow` to
 *     `Principal: "*"` is public; a policy with no such statement is private.
 *  3. `GetPublicAccessBlock` — a bucket that blocks public ACLs and policies
 *     cannot be public, which is a sound conclusion even where (1) is missing.
 *  4. An anonymous read of a key that does not exist — the bucket's own answer
 *     to the world. `404 NoSuchKey` (or a 2xx) means the world got past
 *     authorization: public. `403 AccessDenied` proves much less than it looks:
 *     S3 answers a missing key with 404 only to a caller that also holds
 *     `s3:ListBucket`, and with 403 to one holding `s3:GetObject` alone — the
 *     ordinary public-read misconfiguration. The pinned MinIO answers that
 *     GetObject-only bucket 404 (PRD §12 q1217); the check relies on neither.
 *     So a 403 proves anonymous *listing* is refused, not anonymous *reads*,
 *     and stays `indeterminate`. It reads nothing that exists and writes nothing.
 *
 * On MinIO, which has no ACLs, public access exists only through a bucket
 * policy, so (2) is exact; provision.sh grants the app `s3:GetBucketPolicy` on
 * its buckets for that reason (PRD §12 q1217).
 */

import { randomUUID } from 'node:crypto';

import {
  GetBucketPolicyCommand,
  GetBucketPolicyStatusCommand,
  GetPublicAccessBlockCommand,
} from '@aws-sdk/client-s3';

import type { AnonymousReader, BucketVisibilityReport, S3Sender } from './storage.types.js';

/** SDK error names meaning "this deployment does not implement that call, or not for us". */
const UNSUPPORTED = new Set(['NotImplemented', 'MethodNotAllowed', 'AccessDenied']);
/**
 * The same refusals by HTTP status. MinIO refuses `?policyStatus` to a user
 * without `s3:GetBucketPolicyStatus` with a 403 and an empty body, which the SDK
 * can only name `Unknown` (TASK-108m). Only these statuses — an error the store
 * did not refuse says nothing about the bucket.
 */
const REFUSED_STATUSES = new Set([403, 405, 501]);
/** SDK error names meaning "the call worked; there is simply nothing configured". */
const ABSENT = new Set([
  'NoSuchBucketPolicy',
  'NoSuchPublicAccessBlockConfiguration',
  'NoSuchPublicAccessBlockConfigurationError',
]);

/** Where the anonymous probe reads. Never a real object: the uuid is fresh per check. */
export const VISIBILITY_PROBE_PREFIX = 'jeiger-visibility-probe';

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : String(error);
}

function httpStatusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('$metadata' in error)) return undefined;
  const metadata: unknown = error.$metadata;
  if (typeof metadata !== 'object' || metadata === null || !('httpStatusCode' in metadata)) {
    return undefined;
  }
  return typeof metadata.httpStatusCode === 'number' ? metadata.httpStatusCode : undefined;
}

function isRefusal(error: unknown): boolean {
  const status = httpStatusOf(error);
  return (
    UNSUPPORTED.has(errorName(error)) || (status !== undefined && REFUSED_STATUSES.has(status))
  );
}

function describeError(error: unknown): string {
  const status = httpStatusOf(error);
  return status === undefined ? errorName(error) : `${errorName(error)} (HTTP ${status})`;
}

interface PolicyStatusResponse {
  PolicyStatus?: { IsPublic?: boolean };
}

interface PolicyResponse {
  Policy?: string;
}

interface PublicAccessBlockResponse {
  PublicAccessBlockConfiguration?: {
    BlockPublicAcls?: boolean;
    BlockPublicPolicy?: boolean;
    IgnorePublicAcls?: boolean;
    RestrictPublicBuckets?: boolean;
  };
}

function namesEveryone(principal: unknown): boolean {
  if (principal === '*') return true;
  if (typeof principal !== 'object' || principal === null || !('AWS' in principal)) return false;
  const aws: unknown = principal.AWS;
  return aws === '*' || (Array.isArray(aws) && aws.includes('*'));
}

type PolicyVerdict = 'public' | 'conditional' | 'none' | 'unreadable';

/** What a bucket policy grants the world. `unreadable` when it is not a policy we can read. */
export function policyVerdict(policy: string): PolicyVerdict {
  let parsed: unknown;
  try {
    parsed = JSON.parse(policy);
  } catch {
    return 'unreadable';
  }
  if (typeof parsed !== 'object' || parsed === null || !('Statement' in parsed)) {
    return 'unreadable';
  }
  const raw: unknown = parsed.Statement;
  const statements: unknown[] = Array.isArray(raw) ? raw : [raw];
  let verdict: PolicyVerdict = 'none';
  for (const statement of statements) {
    if (typeof statement !== 'object' || statement === null) return 'unreadable';
    if (!('Effect' in statement) || statement.Effect !== 'Allow') continue;
    if (!('Principal' in statement) || !namesEveryone(statement.Principal)) continue;
    if (!('Condition' in statement)) return 'public';
    verdict = 'conditional';
  }
  return verdict;
}

/** The status and `<Code>` of an anonymous read, as `AnonymousReader` hands them back. */
export function anonymousVerdict(
  bucket: string,
  answer: { readonly status: number; readonly body: string },
): BucketVisibilityReport {
  const code = /<Code>([^<]+)<\/Code>/u.exec(answer.body)?.[1];
  const seen = code === undefined ? `HTTP ${answer.status}` : `HTTP ${answer.status} ${code}`;
  if (answer.status === 403 && code === 'AccessDenied') {
    // A GetObject-only public grant answers a missing key with this too.
    return {
      bucket,
      visibility: 'indeterminate',
      reason: `Anonymous read: anonymous listing refused; object reads unproven (${seen})`,
    };
  }
  if (
    (answer.status === 404 && code === 'NoSuchKey') ||
    (answer.status >= 200 && answer.status < 300)
  ) {
    return { bucket, visibility: 'public', reason: `An anonymous read was let in (${seen})` };
  }
  return { bucket, visibility: 'indeterminate', reason: `Anonymous read: ${seen}` };
}

export async function checkBucketVisibility(
  sender: S3Sender,
  bucket: string,
  readAnonymously?: AnonymousReader,
): Promise<BucketVisibilityReport> {
  const unanswered: string[] = [];

  // 1. GetBucketPolicyStatus
  try {
    const response = (await sender.send(
      new GetBucketPolicyStatusCommand({ Bucket: bucket }),
    )) as PolicyStatusResponse;

    const isPublic = response.PolicyStatus?.IsPublic;
    if (isPublic === true) {
      return { bucket, visibility: 'public', reason: 'GetBucketPolicyStatus reported IsPublic' };
    }
    unanswered.push(
      isPublic === false
        ? 'GetBucketPolicyStatus: not public'
        : 'GetBucketPolicyStatus: no verdict',
    );
  } catch (error) {
    if (ABSENT.has(errorName(error))) {
      // No bucket policy at all is the strongest form of "not public by policy".
      return { bucket, visibility: 'private', reason: 'The bucket has no policy' };
    }
    if (!isRefusal(error)) {
      return {
        bucket,
        visibility: 'indeterminate',
        reason: `GetBucketPolicyStatus: ${describeError(error)}`,
      };
    }
    unanswered.push(`GetBucketPolicyStatus: ${describeError(error)}`);
  }

  // 2. GetBucketPolicy
  try {
    const response = (await sender.send(
      new GetBucketPolicyCommand({ Bucket: bucket }),
    )) as PolicyResponse;

    const verdict = response.Policy === undefined ? 'unreadable' : policyVerdict(response.Policy);
    if (verdict === 'public') {
      return { bucket, visibility: 'public', reason: 'The bucket policy allows anyone to read' };
    }
    if (verdict === 'none') {
      return {
        bucket,
        visibility: 'private',
        reason: 'The bucket policy grants nothing to anyone',
      };
    }
    unanswered.push(
      verdict === 'conditional'
        ? 'GetBucketPolicy: a conditional grant to anyone'
        : 'GetBucketPolicy: unreadable',
    );
  } catch (error) {
    if (ABSENT.has(errorName(error))) {
      return { bucket, visibility: 'private', reason: 'The bucket has no policy' };
    }
    if (!isRefusal(error)) {
      return {
        bucket,
        visibility: 'indeterminate',
        reason: `GetBucketPolicy: ${describeError(error)}`,
      };
    }
    unanswered.push(`GetBucketPolicy: ${describeError(error)}`);
  }

  // 3. GetPublicAccessBlock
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
    unanswered.push('GetPublicAccessBlock: public access is not fully blocked');
  } catch (error) {
    unanswered.push(`GetPublicAccessBlock: ${describeError(error)}`);
  }

  // 4. The world's own answer.
  if (readAnonymously !== undefined) {
    try {
      const answer = await readAnonymously(bucket, `${VISIBILITY_PROBE_PREFIX}/${randomUUID()}`);
      const report = anonymousVerdict(bucket, answer);
      if (report.visibility !== 'indeterminate') return report;
      unanswered.push(report.reason);
    } catch (error) {
      unanswered.push(`Anonymous read: ${errorName(error)}`);
    }
  }

  return { bucket, visibility: 'indeterminate', reason: unanswered.join('; ') };
}
