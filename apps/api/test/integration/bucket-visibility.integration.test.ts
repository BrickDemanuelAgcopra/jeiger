/**
 * The boot check's verdict on the MinIO the data plane runs (TASK-108m).
 *
 * Every storage-using pod on staging logged `Could not confirm bucket
 * "media-private" is private (GetBucketPolicyStatus: Unknown)`, so the check
 * proved nothing there. This suite runs the pinned MinIO and provisions it the
 * way `infra/k8s/data/base/minio/provision.sh` does — `mc anonymous set none`,
 * the `jeiger-media` policy read out of that script, a user holding only it —
 * then boots the real `StorageService` with that user's credentials and reads
 * the line it logs. Two app users: one holding provision.sh's policy now (with
 * the q1217 bucket-metadata grant), one holding it without that statement, as
 * staging-data and prod-data do until the owner applies it.
 *
 * Without the grant, an anonymous 403 on a missing key must not read "is
 * private": it proves anonymous listing refused, not anonymous reads. With it,
 * the bucket policy decides. A bucket made public either way — `mc anonymous
 * set download`, or an anonymous `s3:GetObject`-only policy — must read
 * `public` from both users and from root (whose `?policyStatus` says FALSE).
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ListObjectVersionsCommand, S3Client } from '@aws-sdk/client-s3';
import { Logger } from '@nestjs/common';
import {
  GenericContainer,
  Network,
  Wait,
  type StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { EnvService } from '../../src/env/env.service.js';
import { StorageService } from '../../src/infra/storage/storage.service.js';
import { CONTAINER_IMAGES } from '../setup/containers.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const provisionScript = readFileSync(
  resolve(repoRoot, 'infra/k8s/data/base/minio/provision.sh'),
  'utf8',
);
/** The app user's policy, as the data plane grants it — not a copy that could drift. */
const mediaPolicy = /cat > \/tmp\/policy-media\.json <<'JSON'\n([\s\S]*?)\nJSON/u.exec(
  provisionScript,
)?.[1];

interface PolicyDocument {
  Statement: { Action: string[] }[];
}

/** `jeiger-media` as staging-data holds it until the owner applies q1217's grant. */
function withoutMetadataGrant(policy: string): string {
  const parsed = JSON.parse(policy) as PolicyDocument;
  return JSON.stringify({
    ...parsed,
    Statement: parsed.Statement.filter(
      (statement) => !statement.Action.includes('s3:GetBucketPolicy'),
    ),
  });
}

/** The ordinary public-read misconfiguration: anyone may GET an object, nobody may list. */
const GET_ONLY_POLICY = JSON.stringify({
  Version: '2012-10-17',
  Statement: [
    {
      Effect: 'Allow',
      Principal: { AWS: ['*'] },
      Action: ['s3:GetObject'],
      Resource: ['arn:aws:s3:::media-public/*'],
    },
  ],
});

const ROOT = { accessKeyId: 'visibility-root', secretAccessKey: 'visibility-root-secret' };
const APP = { accessKeyId: 'visibility-media', secretAccessKey: 'visibility-media-secret' };
const APP_BEFORE_GRANT = {
  accessKeyId: 'visibility-media-before',
  secretAccessKey: 'visibility-media-before-secret',
};

let network: StartedNetwork;
let minio: StartedTestContainer;
let endpoint: string;

function envFor(credentials: typeof ROOT, privateBucket: string): EnvService {
  const values: Record<string, string | boolean> = {
    S3_ENDPOINT: endpoint,
    S3_REGION: 'us-east-1',
    S3_ACCESS_KEY_ID: credentials.accessKeyId,
    S3_SECRET_ACCESS_KEY: credentials.secretAccessKey,
    S3_FORCE_PATH_STYLE: true,
    S3_BUCKET_PRIVATE: privateBucket,
    S3_BUCKET_PUBLIC: 'media-public',
    CDN_BASE_URL: 'https://cdn.invalid',
  };
  return {
    get: (key: string) => {
      const value = values[key];
      if (value === undefined) throw new Error(`no ${key}`);
      return value;
    },
  } as unknown as EnvService;
}

/** Boots the service as a pod would and returns what its boot check logged. */
async function bootLines(credentials: typeof ROOT, privateBucket: string): Promise<string[]> {
  const lines: string[] = [];
  const record = (message: unknown) => {
    lines.push(String(message));
  };
  const spies = [
    vi.spyOn(Logger.prototype, 'log').mockImplementation(record),
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(record),
    vi.spyOn(Logger.prototype, 'error').mockImplementation(record),
  ];
  try {
    await new StorageService(envFor(credentials, privateBucket)).onApplicationBootstrap();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return lines;
}

beforeAll(async () => {
  expect(mediaPolicy, 'provision.sh no longer writes /tmp/policy-media.json').toBeDefined();

  network = await new Network().start();
  minio = await new GenericContainer(CONTAINER_IMAGES.minio)
    .withNetwork(network)
    .withNetworkAliases('minio')
    .withEnvironment({
      MINIO_ROOT_USER: ROOT.accessKeyId,
      MINIO_ROOT_PASSWORD: ROOT.secretAccessKey,
      MINIO_BROWSER: 'off',
      MINIO_UPDATE: 'off',
    })
    .withCommand(['server', '/data', '--address', ':9000'])
    .withExposedPorts(9000)
    .withWaitStrategy(Wait.forHttp('/minio/health/live', 9000))
    .start();
  endpoint = `http://${minio.getHost()}:${String(minio.getMappedPort(9000))}`;

  // provision.sh's commands for these two buckets and the media users, with the
  // public bucket made public the way an operator mistake would make it.
  await mc(
    [
      'mc mb --ignore-existing j/media-private',
      'mc anonymous set none j/media-private',
      'mc version enable j/media-private',
      'mc mb --ignore-existing j/media-public',
      'mc anonymous set download j/media-public',
      'mc admin policy create j jeiger-media /work/policy-media.json',
      'mc admin policy create j jeiger-media-before-grant /work/policy-before.json',
      `mc admin user add j ${APP.accessKeyId} ${APP.secretAccessKey}`,
      `mc admin policy attach j jeiger-media --user ${APP.accessKeyId}`,
      `mc admin user add j ${APP_BEFORE_GRANT.accessKeyId} ${APP_BEFORE_GRANT.secretAccessKey}`,
      `mc admin policy attach j jeiger-media-before-grant --user ${APP_BEFORE_GRANT.accessKeyId}`,
    ],
    [
      { content: mediaPolicy ?? '', target: '/work/policy-media.json' },
      { content: withoutMetadataGrant(mediaPolicy ?? '{}'), target: '/work/policy-before.json' },
    ],
  );
});

/** Runs `mc` as root against the suite's MinIO, as the provision Job does. */
async function mc(
  commands: string[],
  files: { content: string; target: string }[] = [],
): Promise<void> {
  const script = [
    'set -eu',
    `mc alias set j http://minio:9000 ${ROOT.accessKeyId} ${ROOT.secretAccessKey}`,
    ...commands,
  ].join('\n');
  await new GenericContainer(CONTAINER_IMAGES.minioClient)
    .withNetwork(network)
    .withEnvironment({ MC_CONFIG_DIR: '/tmp/mc' })
    .withCopyContentToContainer([...files, { content: script, target: '/work/run.sh' }])
    .withEntrypoint(['sh', '/work/run.sh'])
    .withWaitStrategy(Wait.forOneShotStartup())
    .withStartupTimeout(120_000)
    .start();
}

afterAll(async () => {
  await minio.stop();
  await network.stop();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the boot check on the pinned MinIO, provisioned like staging', () => {
  it('does not read "is private" for media-private with the credential staging holds today', async () => {
    const lines = await bootLines(APP_BEFORE_GRANT, 'media-private');

    expect(lines).toEqual([
      'Could not confirm bucket "media-private" is private (GetBucketPolicyStatus: Unknown (HTTP 403); ' +
        'GetBucketPolicy: AccessDenied (HTTP 403); GetPublicAccessBlock: NotImplemented (HTTP 501); ' +
        'Anonymous read: anonymous listing refused; object reads unproven (HTTP 403 AccessDenied)).',
    ]);
  });

  it('reads "is private (The bucket has no policy)" for media-private with the q1217 grant', async () => {
    const lines = await bootLines(APP, 'media-private');

    expect(lines).toEqual(['Bucket "media-private" is private (The bucket has no policy)']);
  });

  it('reads "is private" from root for media-private (no bucket policy)', async () => {
    const lines = await bootLines(ROOT, 'media-private');

    expect(lines).toEqual(['Bucket "media-private" is private (The bucket has no policy)']);
  });

  describe.each([
    ['made public with `mc anonymous set download`', null],
    ['made public with an anonymous GetObject-only policy', GET_ONLY_POLICY],
  ] as const)('a bucket %s', (_, policy) => {
    beforeAll(async () => {
      if (policy !== null) {
        await mc(
          ['mc anonymous set-json /work/get-only.json j/media-public'],
          [{ content: policy, target: '/work/get-only.json' }],
        );
      }
    });

    it.each([
      // Without the grant only the world can answer, and this MinIO lets it
      // reach "no such key" for both variants (TASK-108m capture).
      [
        'the credential staging holds today',
        APP_BEFORE_GRANT,
        'An anonymous read was let in (HTTP 404 NoSuchKey)',
      ],
      ['the q1217 grant', APP, 'The bucket policy allows anyone to read'],
      [
        'root, although ?policyStatus tells it FALSE',
        ROOT,
        'The bucket policy allows anyone to read',
      ],
    ] as const)('reads "public" with %s', async (__, credentials, reason) => {
      const lines = await bootLines(credentials, 'media-public');

      expect(lines).toEqual([
        `SECURITY: bucket "media-public" is publicly readable (${reason}). ` +
          'It holds private media and must be made private immediately.',
      ]);
    });
  });

  it('wrote nothing: both buckets hold no object and no delete marker', async () => {
    const root = new S3Client({
      endpoint,
      region: 'us-east-1',
      forcePathStyle: true,
      credentials: ROOT,
    });
    const listings = await Promise.all(
      ['media-private', 'media-public'].map((bucket) =>
        root.send(new ListObjectVersionsCommand({ Bucket: bucket })),
      ),
    );
    for (const listing of listings) {
      expect(listing.Versions ?? []).toEqual([]);
      expect(listing.DeleteMarkers ?? []).toEqual([]);
    }
    root.destroy();
  });
});
