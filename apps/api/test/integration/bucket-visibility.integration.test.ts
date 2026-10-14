/**
 * The boot check's verdict on the MinIO the data plane runs (TASK-108m).
 *
 * Every storage-using pod on staging logged `Could not confirm bucket
 * "media-private" is private (GetBucketPolicyStatus: Unknown)`, so the check
 * proved nothing there. This suite runs the pinned MinIO and provisions it the
 * way `infra/k8s/data/base/minio/provision.sh` does — `mc anonymous set none`,
 * the `jeiger-media` policy read out of that script, a user holding only it —
 * then boots the real `StorageService` with that user's credentials and reads
 * the line it logs. A bucket made public with `mc anonymous set download` must
 * read `public`, from the app's credential and from root's (whose
 * `?policyStatus` says FALSE for it).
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

const ROOT = { accessKeyId: 'visibility-root', secretAccessKey: 'visibility-root-secret' };
const APP = { accessKeyId: 'visibility-media', secretAccessKey: 'visibility-media-secret' };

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

  // provision.sh's commands for these two buckets and the media user, with the
  // public bucket made public the way an operator mistake would make it.
  const script = [
    'set -eu',
    `mc alias set j http://minio:9000 ${ROOT.accessKeyId} ${ROOT.secretAccessKey}`,
    'mc mb --ignore-existing j/media-private',
    'mc anonymous set none j/media-private',
    'mc version enable j/media-private',
    'mc mb --ignore-existing j/media-public',
    'mc anonymous set download j/media-public',
    'mc admin policy create j jeiger-media /work/policy-media.json',
    `mc admin user add j ${APP.accessKeyId} ${APP.secretAccessKey}`,
    `mc admin policy attach j jeiger-media --user ${APP.accessKeyId}`,
  ].join('\n');
  await new GenericContainer(CONTAINER_IMAGES.minioClient)
    .withNetwork(network)
    .withEnvironment({ MC_CONFIG_DIR: '/tmp/mc' })
    .withCopyContentToContainer([
      { content: mediaPolicy ?? '', target: '/work/policy-media.json' },
      { content: script, target: '/work/provision.sh' },
    ])
    .withEntrypoint(['sh', '/work/provision.sh'])
    .withWaitStrategy(Wait.forOneShotStartup())
    .withStartupTimeout(120_000)
    .start();
});

afterAll(async () => {
  await minio.stop();
  await network.stop();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the boot check on the pinned MinIO, provisioned like staging', () => {
  it('reads "is private" for media-private with the app credential', async () => {
    const lines = await bootLines(APP, 'media-private');

    expect(lines).toEqual([
      'Bucket "media-private" is private (An anonymous read was refused (HTTP 403 AccessDenied))',
    ]);
  });

  it('reads "public" for a bucket made public, with the app credential', async () => {
    const lines = await bootLines(APP, 'media-public');

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('SECURITY: bucket "media-public" is publicly readable');
    expect(lines[0]).toContain('An anonymous read was let in (HTTP 404 NoSuchKey)');
  });

  it('reads "public" from root too, although ?policyStatus tells root FALSE', async () => {
    const lines = await bootLines(ROOT, 'media-public');

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('SECURITY: bucket "media-public" is publicly readable');
    expect(lines[0]).toContain('The bucket policy allows anyone to read');
  });

  it('reads "is private" from root for media-private (no bucket policy)', async () => {
    const lines = await bootLines(ROOT, 'media-private');

    expect(lines).toEqual(['Bucket "media-private" is private (The bucket has no policy)']);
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
