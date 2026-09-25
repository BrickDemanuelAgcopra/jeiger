/**
 * The narrow client ports must actually be satisfied by the real clients.
 *
 * `RedisStreams`, `CassandraDriverClient` and the rest exist so that a unit
 * test can supply a six-method fake instead of a driver's whole surface. The
 * risk that buys is drift: a port whose signature no longer matches the library
 * would still compile everywhere it is *used*, and only fail when a real client
 * is assigned to it — which, without this file, happens for the first time in
 * production.
 *
 * The assignments below are the assertion. `pnpm typecheck` covers `test/**`,
 * so a mismatch is a compile error; the runtime body only exists to give the
 * file a place in the suite.
 */

import type { S3Client } from '@aws-sdk/client-s3';
import type { Client as CassandraClient } from 'cassandra-driver';
import type { Redis } from 'ioredis';
import { describe, expect, it } from 'vitest';

import type { CassandraDriverClient } from '../../src/infra/cassandra/cassandra.types.js';
import type {
  RedisCounter,
  RedisDisconnectable,
  RedisHyperLogLog,
  RedisKeyValue,
  RedisMultiKeyValue,
  RedisPinger,
  RedisQuotaCounter,
  RedisStreams,
} from '../../src/infra/redis/redis.types.js';
import type { S3Sender } from '../../src/infra/storage/storage.types.js';

// Assigning the real client type to each port is the check. If ioredis changes
// `xautoclaim`'s arity, or `cassandra-driver` changes `batch`, this stops
// compiling here rather than failing at runtime.
type AssertAssignable<TPort, TClient extends TPort> = TClient;

type RedisSatisfiesPorts = AssertAssignable<
  RedisPinger &
    RedisKeyValue &
    RedisMultiKeyValue &
    RedisCounter &
    RedisQuotaCounter &
    RedisHyperLogLog &
    RedisStreams &
    RedisDisconnectable,
  Redis
>;
type CassandraSatisfiesPort = AssertAssignable<CassandraDriverClient, CassandraClient>;
type S3SatisfiesPort = AssertAssignable<S3Sender, S3Client>;

describe('infra client ports', () => {
  it('are satisfied by the real clients (asserted at compile time)', () => {
    // The three type aliases above are the test. This keeps the file honest as
    // a suite member and fails loudly if someone deletes them.
    const checked: [RedisSatisfiesPorts?, CassandraSatisfiesPort?, S3SatisfiesPort?] = [];

    expect(checked).toHaveLength(0);
  });
});
