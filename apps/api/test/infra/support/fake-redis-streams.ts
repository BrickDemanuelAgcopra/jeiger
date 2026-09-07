/**
 * An in-memory Redis Streams double good enough to exercise the consumer.
 *
 * It implements the six commands `EventBusConsumer` issues, including the parts
 * that actually decide behaviour: a pending-entry list per group with delivery
 * counts and idle times, so "unacknowledged entries come back" and "a poison
 * message is dead-lettered on the fifth delivery" are properties of the double
 * rather than assumptions the test makes about one.
 *
 * The integration suite runs the same consumer against a real Redis; this exists
 * so the branch-by-branch cases (a claim that loses a race, a decode failure)
 * can be provoked deterministically and without Docker.
 */

import type { RedisStreamReadReply, RedisStreams } from '../../../src/infra/redis/redis.types.js';

interface StreamEntry {
  id: string;
  fields: string[];
}

interface PendingEntry {
  id: string;
  consumer: string;
  deliveryCount: number;
  deliveredAt: number;
}

interface Group {
  /** Index into the stream of the next never-delivered entry. */
  cursor: number;
  pending: Map<string, PendingEntry>;
}

export class FakeRedisStreams implements RedisStreams {
  private readonly streams = new Map<string, StreamEntry[]>();
  private readonly groups = new Map<string, Map<string, Group>>();
  private sequence = 0;
  /** Advanced by tests to make entries look idle without waiting. */
  now = Date.now();

  entries(key: string): StreamEntry[] {
    return this.streams.get(key) ?? [];
  }

  pendingFor(key: string, group: string): PendingEntry[] {
    return [...(this.groups.get(key)?.get(group)?.pending.values() ?? [])];
  }

  /** Makes every pending entry look `ms` older, so a reclaim sweep sees it. */
  advance(ms: number): void {
    this.now += ms;
  }

  xadd(
    key: string,
    _maxlenToken: 'MAXLEN',
    _approximate: '~',
    _count: number,
    _id: '*',
    ...fieldsAndValues: string[]
  ): Promise<string | null> {
    this.sequence += 1;
    const id = `${this.now}-${this.sequence}`;
    const stream = this.streams.get(key) ?? [];
    stream.push({ id, fields: [...fieldsAndValues] });
    this.streams.set(key, stream);
    return Promise.resolve(id);
  }

  xgroup(
    _subcommand: 'CREATE',
    key: string,
    group: string,
    _id: '$' | '0',
    _mkstream: 'MKSTREAM',
  ): Promise<unknown> {
    const groups = this.groups.get(key) ?? new Map<string, Group>();
    if (groups.has(group)) {
      return Promise.reject(new Error('BUSYGROUP Consumer Group name already exists'));
    }
    groups.set(group, { cursor: 0, pending: new Map() });
    this.groups.set(key, groups);
    this.streams.set(key, this.streams.get(key) ?? []);
    return Promise.resolve('OK');
  }

  xreadgroup(
    _groupToken: 'GROUP',
    group: string,
    consumer: string,
    _countToken: 'COUNT',
    count: number,
    _blockToken: 'BLOCK',
    _milliseconds: number,
    _streamsToken: 'STREAMS',
    ...keysAndIds: string[]
  ): Promise<RedisStreamReadReply> {
    const keys = keysAndIds.slice(0, keysAndIds.length / 2);
    const reply: [string, [string, string[] | null][]][] = [];

    for (const key of keys) {
      const state = this.groups.get(key)?.get(group);
      if (!state) continue;

      const stream = this.streams.get(key) ?? [];
      const batch = stream.slice(state.cursor, state.cursor + count);
      if (batch.length === 0) continue;

      state.cursor += batch.length;
      for (const entry of batch) {
        state.pending.set(entry.id, {
          id: entry.id,
          consumer,
          deliveryCount: 1,
          deliveredAt: this.now,
        });
      }
      reply.push([key, batch.map((entry) => [entry.id, entry.fields])]);
    }

    return Promise.resolve(reply.length > 0 ? reply : null);
  }

  xack(key: string, group: string, id: string): Promise<number> {
    const state = this.groups.get(key)?.get(group);
    return Promise.resolve(state?.pending.delete(id) ? 1 : 0);
  }

  xpending(
    key: string,
    group: string,
    _idleToken: 'IDLE',
    minIdleTime: number,
    _start: '-',
    _end: '+',
    count: number,
  ): Promise<unknown[]> {
    const state = this.groups.get(key)?.get(group);
    if (!state) return Promise.resolve([]);

    const eligible = [...state.pending.values()]
      .filter((entry) => this.now - entry.deliveredAt >= minIdleTime)
      .slice(0, count)
      .map((entry) => [
        entry.id,
        entry.consumer,
        this.now - entry.deliveredAt,
        entry.deliveryCount,
      ]);

    return Promise.resolve(eligible);
  }

  xclaim(
    key: string,
    group: string,
    consumer: string,
    minIdleTime: number,
    id: string,
  ): Promise<unknown[]> {
    const state = this.groups.get(key)?.get(group);
    const entry = state?.pending.get(id);
    // Redis answers with nothing when the entry is no longer eligible — because
    // another consumer claimed it, or it was acknowledged in between.
    if (!state || !entry || this.now - entry.deliveredAt < minIdleTime) {
      return Promise.resolve([]);
    }

    entry.consumer = consumer;
    entry.deliveryCount += 1;
    entry.deliveredAt = this.now;

    const source = (this.streams.get(key) ?? []).find((candidate) => candidate.id === id);
    return Promise.resolve(source ? [[source.id, source.fields]] : []);
  }
}
