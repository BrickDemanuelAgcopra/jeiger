/**
 * A Sentinel failover behind `redis-haproxy`, and a client that recovers on its
 * own (TASK-108w).
 *
 * On staging (rc.7) Sentinel promoted a new master. `redis-haproxy` sent *new*
 * connections to it but left established ones on the demoted node. Every
 * consumer group then logged "Read loop error: READONLY You can't write against
 * a read only replica" thousands of times, BullMQ did the same, and nothing
 * recovered until the pods were restarted.
 *
 * This suite rebuilds that situation without Sentinel or HAProxy:
 *
 *  - two real Redis nodes on one Docker network, `redis-a` the master and
 *    `redis-b` its replica;
 *  - an in-process TCP forwarder in place of HAProxy, with the exact behaviour
 *    that broke staging. A new connection goes to whichever node it believes is
 *    the master, an established one stays piped to the node it was opened
 *    against, and it notices a failover six seconds late, as HAProxy's
 *    role check does;
 *  - a scripted failover: `REPLICAOF NO ONE` on the replica, `REPLICAOF` on the
 *    old master, then the forwarder points at the new one.
 *
 * The control test shows the harness reproduces the bug: a client without
 * `reconnectOnError` stays on the demoted node and every write answers
 * READONLY. The other four show the event-bus publisher, an event-bus consumer
 * (its own duplicate), a BullMQ queue and a BullMQ worker each recovering on
 * the `redisOptionsFor` connections with no restart. A consumer's message is
 * sent on a connection opened after the failover, so a producer's failure
 * cannot hide the consumer's. With `reconnectOnError` removed from
 * `redisOptionsFor`, all four fail (mutation-checked at TASK-108w).
 */

import { DomainEventEnvelopeSchema, type DomainEventEnvelope } from '@jeiger/contracts';
import { Worker } from 'bullmq';
import { Redis, type RedisOptions } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { createServer, connect, type Server, type Socket } from 'node:net';
import {
  GenericContainer,
  Network,
  Wait,
  type StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { streamKey } from '../../src/infra/event-bus/event-bus.constants.js';
import { EventBusConsumer } from '../../src/infra/event-bus/event-bus.consumer.js';
import { EventBusPublisher } from '../../src/infra/event-bus/event-bus.publisher.js';
import { QUEUE_KEY_PREFIX } from '../../src/infra/queue/queue.constants.js';
import { QueueService } from '../../src/infra/queue/queue.service.js';
import { redisOptionsFor } from '../../src/infra/redis/redis.factory.js';
import type { RedisDuplicableStreams, RedisStreams } from '../../src/infra/redis/redis.types.js';
import { CONTAINER_IMAGES } from '../setup/containers.js';

/**
 * How long redis-haproxy keeps routing to a node after it stops answering
 * `role:master`. The config says two failed checks one second apart
 * (`check inter 1s fall 2`), but a failing check waits out `timeout check 2s`
 * for a `role:master` that never comes. Measured against the pinned
 * haproxy 3.4.4 image at TASK-108w, the session was cut 6.4 s after the
 * failover.
 */
const HAPROXY_DETECTION_MS = 6_000;

/** Long enough for the consumer's 5 s back-off after an error, then a read. */
const RECOVERY_TIMEOUT_MS = 45_000;

interface Node {
  readonly alias: 'redis-a' | 'redis-b';
  readonly container: StartedTestContainer;
  /** A direct connection for the test's own admin commands, never forwarded. */
  readonly admin: Redis;
}

let network: StartedNetwork;
let nodes: [Node, Node];
let master: Node;
let forwarder: Forwarder;
/** Closed in `afterAll` whatever a test left open. */
const clients: Redis[] = [];

/**
 * HAProxy without `on-marked-down shutdown-sessions`: it picks the master for
 * each new connection and leaves established ones alone.
 */
interface Forwarder {
  readonly url: string;
  pointAt(node: Node): void;
  close(): Promise<void>;
}

async function startForwarder(initial: Node): Promise<Forwarder> {
  let target = initial;
  const sockets = new Set<Socket>();

  const server: Server = createServer((downstream) => {
    const upstream = connect(target.container.getMappedPort(6379), target.container.getHost());
    for (const socket of [downstream, upstream]) {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      // A reset on one side ends the pair, as a proxy's would.
      socket.on('error', () => {
        downstream.destroy();
        upstream.destroy();
      });
    }
    downstream.pipe(upstream);
    upstream.pipe(downstream);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no forwarder port');

  return {
    url: `redis://127.0.0.1:${address.port}`,
    pointAt(node) {
      target = node;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function client(options: RedisOptions): Redis {
  const connection = new Redis(forwarder.url, options);
  // An unhandled 'error' event ends the process (see RedisRegistry).
  connection.on('error', () => undefined);
  clients.push(connection);
  return connection;
}

async function replicationField(node: Node, field: string): Promise<string | undefined> {
  const info = await node.admin.info('replication');
  return new RegExp(`^${field}:(.*)$`, 'm').exec(info)?.[1]?.trim();
}

/**
 * Sentinel's failover, scripted: promote the replica, demote the master, and
 * point the forwarder at the new master. Established connections stay where
 * they were.
 */
async function failover(): Promise<void> {
  const [a, b] = nodes;
  const demoted = master;
  const promoted = master === a ? b : a;

  // Every write so far has reached the replica before it takes over.
  await demoted.admin.call('WAIT', '1', '5000');

  await promoted.admin.call('REPLICAOF', 'NO', 'ONE');
  await demoted.admin.call('REPLICAOF', promoted.alias, '6379');
  master = promoted;

  // HAProxy does not move at the instant of the failover (see
  // HAPROXY_DETECTION_MS). The delay matters. Redis 8 answers a client parked on XREADGROUP or BZPOPMIN with
  // UNBLOCKED and then *closes* it when the node is demoted (probed against
  // the pinned image at TASK-108w). ioredis reconnects within ~200 ms, inside
  // that window, and lands on the demoted node again. A forwarder that moved
  // instantly let a parked consumer recover with no fix at all.
  await new Promise((resolve) => setTimeout(resolve, HAPROXY_DETECTION_MS));
  forwarder.pointAt(promoted);

  // The demoted node resyncs from the new master. Waiting for the link means
  // the clients under test meet READONLY, which is what staging saw, and not
  // a transient LOADING.
  await vi.waitFor(
    async () => {
      expect(await replicationField(demoted, 'role')).toBe('slave');
      expect(await replicationField(demoted, 'master_link_status')).toBe('up');
    },
    { timeout: 30_000, interval: 250 },
  );
}

function envelope(): DomainEventEnvelope {
  return DomainEventEnvelopeSchema.parse({
    id: randomUUID(),
    version: 1,
    occurredAt: new Date().toISOString(),
    name: 'rps.result',
    actor: { type: 'system' },
    subject: { type: 'rps_game', id: randomUUID() },
    payload: { winnerId: 'a', loserId: 'b' },
  });
}

/** Publishes on a connection opened now, so it reaches the current master. */
async function publishFresh(event: DomainEventEnvelope): Promise<void> {
  const publisher = new EventBusPublisher(
    client({
      ...redisOptionsFor('streams', 'failover'),
      reconnectOnError: null,
    }) as unknown as RedisDuplicableStreams,
  );
  await publisher.publishEnvelope(event);
  await publisher.onApplicationShutdown();
}

/** Enqueues on a connection opened now, so it reaches the current master. */
async function enqueueFresh(name: string, marker: string): Promise<void> {
  const queues = new QueueService(
    client({ ...redisOptionsFor('queue', 'failover'), reconnectOnError: null }),
  );
  await queues.queueFor(name).add('job', { marker });
  await queues.onApplicationShutdown();
}

async function startNode(alias: Node['alias'], command: string[]): Promise<Node> {
  const container = await new GenericContainer(CONTAINER_IMAGES.redis)
    .withNetwork(network)
    .withNetworkAliases(alias)
    .withCommand(command)
    .withExposedPorts(6379)
    .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
    .start();
  const admin = new Redis(container.getMappedPort(6379), container.getHost());
  return { alias, container, admin };
}

beforeAll(async () => {
  network = await new Network().start();
  const a = await startNode('redis-a', ['redis-server']);
  const b = await startNode('redis-b', ['redis-server', '--replicaof', 'redis-a', '6379']);
  nodes = [a, b];
  master = a;
  await vi.waitFor(
    async () => {
      expect(await replicationField(b, 'master_link_status')).toBe('up');
    },
    { timeout: 30_000, interval: 250 },
  );
  forwarder = await startForwarder(a);
});

afterAll(async () => {
  await Promise.allSettled(clients.map(async (connection) => connection.quit()));
  for (const connection of clients) connection.disconnect();
  await forwarder.close();
  await Promise.all(
    nodes.map(async (node) => {
      node.admin.disconnect();
      await node.container.stop();
    }),
  );
  await network.stop();
});

describe('a client connected before a failover', () => {
  it('without reconnectOnError, stays on the demoted node and every write answers READONLY', async () => {
    // The harness reproduces staging's rc.7 state, so the next two tests mean something.
    const stuck = client({ ...redisOptionsFor('cache', 'failover'), reconnectOnError: null });
    const key = `failover:control:${randomUUID()}`;
    await stuck.set(key, 'before');

    await failover();

    await expect(stuck.set(key, 'after')).rejects.toThrow(/^READONLY/);
    await expect(stuck.set(key, 'again')).rejects.toThrow(/^READONLY/);
    // A connection opened now reaches the new master, as HAProxy's would.
    const fresh = client(redisOptionsFor('cache', 'failover'));
    await expect(fresh.set(key, 'fresh')).resolves.toBe('OK');
  });

  it('an event-bus publisher recovers by itself', async () => {
    const streams = client(redisOptionsFor('streams', 'failover'));
    const publisher = new EventBusPublisher(streams as unknown as RedisDuplicableStreams);
    const key = streamKey('rps.result');

    try {
      await publisher.publishEnvelope(envelope());
      const before = await master.admin.xlen(key);

      await failover();

      // The publisher's socket is still on the demoted node. The XADD answers
      // READONLY, the client reconnects, and the resend lands on the new master.
      await publisher.publishEnvelope(envelope());
      expect(await master.admin.xlen(key)).toBe(before + 1);
    } finally {
      await publisher.onApplicationShutdown();
    }
  });

  it(
    'an event-bus consumer recovers by itself',
    async () => {
      const streams = client(redisOptionsFor('streams', 'failover'));
      // Each consumer reads on its own duplicate, as EventBusRegistry gives it.
      const consumerConnection = streams.duplicate();
      consumerConnection.on('error', () => undefined);
      clients.push(consumerConnection);

      const received: string[] = [];
      const consumer = new EventBusConsumer(
        consumerConnection as unknown as RedisStreams,
        `cg:Failover-${randomUUID().slice(0, 8)}`,
        'Failover:1',
        [
          {
            eventName: 'rps.result',
            handle: (event) => {
              received.push(event.id);
            },
            label: 'FailoverTest.onResult',
          },
        ],
      );

      try {
        await consumer.ensureGroups();
        consumer.startReading();

        const before = envelope();
        await publishFresh(before);
        await vi.waitFor(() => expect(received).toContain(before.id), { timeout: 15_000 });

        await failover();

        // Published on a connection opened after the failover, so only the
        // consumer's recovery is under test. Its parked XREADGROUP is unblocked
        // by the role change (UNBLOCKED), and its next read meets READONLY.
        const after = envelope();
        await publishFresh(after);
        await vi.waitFor(() => expect(received).toContain(after.id), {
          timeout: RECOVERY_TIMEOUT_MS,
          interval: 250,
        });
      } finally {
        consumer.halt();
        consumerConnection.disconnect();
        await consumer.stop();
      }
    },
    RECOVERY_TIMEOUT_MS + 60_000,
  );

  it('a BullMQ queue recovers by itself', async () => {
    const queues = new QueueService(client(redisOptionsFor('queue', 'failover')));
    const name = `failover-${randomUUID().slice(0, 8)}`;

    try {
      await queues.queueFor(name).add('job', { marker: 'before' });

      await failover();

      // The queue's EVALSHA answers "READONLY … script: …", which still starts
      // with READONLY, so it is resent to the new master.
      await queues.queueFor(name).add('job', { marker: 'after' });
      expect(await queues.queueFor(name).getWaitingCount()).toBe(2);
    } finally {
      await queues.onApplicationShutdown();
    }
  });

  it(
    'a BullMQ worker recovers by itself',
    async () => {
      const connection = client(redisOptionsFor('queue', 'failover'));
      const name = `failover-${randomUUID().slice(0, 8)}`;
      const processed: string[] = [];
      // The worker duplicates the connection it is given for its blocking client.
      const worker = new Worker(
        name,
        async (job) => {
          processed.push(String(job.data.marker));
        },
        { connection, prefix: QUEUE_KEY_PREFIX },
      );
      worker.on('error', () => undefined);

      try {
        await enqueueFresh(name, 'before');
        await vi.waitFor(() => expect(processed).toContain('before'), { timeout: 15_000 });

        await failover();

        // Enqueued on a connection opened after the failover, so only the
        // worker's recovery is under test.
        await enqueueFresh(name, 'after');
        await vi.waitFor(() => expect(processed).toContain('after'), {
          timeout: RECOVERY_TIMEOUT_MS,
          interval: 250,
        });
      } finally {
        await worker.close(true);
      }
    },
    RECOVERY_TIMEOUT_MS + 60_000,
  );
});
