/**
 * The revalidation push (P90 · `CMS-1`; ADR-116 §4): signed, sent to **every**
 * address the host resolves to, failing the job when any pod did not take it,
 * and a no-op — not a failure — when nothing is configured. The Node transport
 * is exercised against a real HTTP server, so the Host header, the body and the
 * signature are the bytes a web pod would receive.
 */

import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CMS_SIGNATURE_HEADER } from '@jeiger/contracts';
import { verifyCmsRevalidation } from '@jeiger/contracts/cms-crypto';
import type { Job } from 'bullmq';

import type { EnvService } from '../../../src/env/env.service.js';
import type { QueueService } from '../../../src/infra/queue/queue.service.js';
import { CmsProcessor } from '../../../src/modules/cms/cms-jobs.module.js';
import {
  CmsRevalidationPusher,
  RevalidationFailedError,
} from '../../../src/modules/cms/revalidation/cms-revalidation.pusher.js';
import {
  NodeRevalidationTransport,
  type CmsRevalidationTransport,
  type ResolvedAddress,
} from '../../../src/modules/cms/revalidation/cms-revalidation.transport.js';

const SECRET = 'a-revalidation-secret-at-least-32-chars';

function env(values: Record<string, string>): EnvService {
  return { optional: (key: string) => values[key] } as unknown as EnvService;
}

interface Received {
  readonly host: string | undefined;
  readonly signature: string | undefined;
  readonly body: string;
}

async function listen(
  status = 200,
): Promise<{ server: Server; port: number; received: Received[] }> {
  const received: Received[] = [];
  const server = createServer((request: IncomingMessage, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
    });
    request.on('end', () => {
      const signature = request.headers[CMS_SIGNATURE_HEADER];
      received.push({
        host: request.headers.host,
        signature: Array.isArray(signature) ? signature[0] : signature,
        body,
      });
      response.statusCode = status;
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: (server.address() as AddressInfo).port, received };
}

describe('CmsRevalidationPusher', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
          }),
      ),
    );
  });

  it('is a no-op when no URL is configured', async () => {
    const pusher = new CmsRevalidationPusher(env({}), new NodeRevalidationTransport());
    expect(await pusher.push(['cms:home'])).toEqual({ skipped: 'unconfigured' });
  });

  it('pushes nothing when the URL has no secret beside it', async () => {
    const pusher = new CmsRevalidationPusher(
      env({ CMS_REVALIDATE_URL: 'http://web.internal:3000/api/revalidate' }),
      new NodeRevalidationTransport(),
    );
    expect(await pusher.push(['cms:home'])).toEqual({ skipped: 'no_secret' });
  });

  it('posts the signed tags with the configured Host, to every resolved address', async () => {
    const { server, port, received } = await listen();
    servers.push(server);
    // Two "pods" that are the same socket, so one server sees both requests.
    const resolved: ResolvedAddress[] = [
      { address: '127.0.0.1', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ];
    const asked: string[] = [];
    const transport = new NodeRevalidationTransport(async (hostname) => {
      asked.push(hostname);
      return resolved;
    });
    const pusher = new CmsRevalidationPusher(
      env({
        CMS_REVALIDATE_URL: `http://web-pods.jeiger.svc:${String(port)}/api/revalidate`,
        CMS_REVALIDATE_SECRET: SECRET,
      }),
      transport,
    );

    const now = new Date();
    expect(await pusher.push(['cms:page:about', 'cms:pages'], now)).toEqual({ pushed: 2 });
    expect(asked).toEqual(['web-pods.jeiger.svc']);
    expect(received).toHaveLength(2);
    for (const request of received) {
      expect(request.host).toBe(`web-pods.jeiger.svc:${String(port)}`);
      expect(JSON.parse(request.body)).toEqual({ tags: ['cms:page:about', 'cms:pages'] });
      expect(verifyCmsRevalidation(SECRET, request.body, request.signature, now)).toBe(true);
    }
  });

  it('fails the job when any address refuses, naming it', async () => {
    const answers = new Map([
      ['10.0.0.1', 200],
      ['10.0.0.2', 503],
    ]);
    const transport: CmsRevalidationTransport = {
      resolve: async () => [
        { address: '10.0.0.1', family: 4 },
        { address: '10.0.0.2', family: 4 },
      ],
      post: async (_url, target) => answers.get(target.address) ?? 0,
    };
    const pusher = new CmsRevalidationPusher(
      env({ CMS_REVALIDATE_URL: 'http://web:3000/api/revalidate', CMS_REVALIDATE_SECRET: SECRET }),
      transport,
    );
    const error = await pusher.push(['cms:home']).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(RevalidationFailedError);
    expect((error as Error).message).toContain('reached 1 of 2');
    expect((error as Error).message).toContain('10.0.0.2 answered 503');
  });

  it('fails when the host resolves to nothing, and refuses a tag that is not the CMS’s', async () => {
    const transport: CmsRevalidationTransport = { resolve: async () => [], post: async () => 200 };
    const pusher = new CmsRevalidationPusher(
      env({ CMS_REVALIDATE_URL: 'http://web:3000/api/revalidate', CMS_REVALIDATE_SECRET: SECRET }),
      transport,
    );
    await expect(pusher.push(['cms:home'])).rejects.toBeInstanceOf(RevalidationFailedError);
    await expect(pusher.push(['public-flags'])).rejects.toThrow();
  });

  it('times out a pod that never answers', async () => {
    const server = createServer(() => {
      // Never answers.
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const transport = new NodeRevalidationTransport(
      async () => [{ address: '127.0.0.1', family: 4 }],
      200,
    );
    await expect(
      transport.post(
        new URL(`http://web:${String(port)}/x`),
        { address: '127.0.0.1', family: 4 },
        '{}',
        {},
      ),
    ).rejects.toThrow('no answer within 200 ms');
    server.closeAllConnections();
  });
});

describe('CmsProcessor', () => {
  let pushed: string[][];
  let processor: CmsProcessor;

  beforeEach(() => {
    pushed = [];
    const pusher = {
      push: async (tags: readonly string[]) => {
        pushed.push([...tags]);
        return { pushed: 1 };
      },
    } as unknown as CmsRevalidationPusher;
    processor = new CmsProcessor({} as QueueService, pusher);
  });

  const handle = (name: string, data: unknown) =>
    (processor as unknown as { handle(job: Job): Promise<unknown> }).handle({ name, data } as Job);

  it('pushes a revalidate job’s tags', async () => {
    await handle('revalidate', { tags: ['cms:home'] });
    expect(pushed).toEqual([['cms:home']]);
  });

  it('fails a job name it does not know, and a malformed job, without retrying', async () => {
    await expect(handle('purge', { tags: ['cms:home'] })).rejects.toThrow('no handler');
    await expect(handle('revalidate', { tags: [] })).rejects.toThrow('no valid tag list');
    expect(pushed).toEqual([]);
  });
});
