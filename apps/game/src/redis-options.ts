/**
 * `REDIS_URL` as ioredis options for Colyseus' presence and driver (P59).
 *
 * Colyseus accepts a URL, and a URL gives ioredis its defaults — one of which,
 * `maxRetriesPerRequest: 20`, is what took the room server down when the image
 * was started with Redis unreachable: after twenty reconnect attempts every
 * queued command rejects, the matchmaker's setup promise has no handler, Node
 * turns the unhandled rejection into an exception, and Colyseus' shutdown hook
 * exits the process. An outage of Redis became a crash loop of the game server.
 *
 * `maxRetriesPerRequest: null` makes a command wait for the connection instead,
 * so the matchmaker simply starts when Redis comes back. `/health/ready` stays
 * 503 in the meantime (its Redis probe times out), which is the right signal.
 *
 * Parsed here rather than handed over as a string because ioredis' URL form
 * cannot carry that option.
 */

import type { RedisPresence } from '@colyseus/redis-presence';

type PresenceOptions = Exclude<
  NonNullable<ConstructorParameters<typeof RedisPresence>[0]>,
  number | string | readonly unknown[]
>;

export type RedisClientOptions = Extract<PresenceOptions, { host?: string }>;

export function redisOptionsFrom(url: string): RedisClientOptions {
  const parsed = new URL(url);
  if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
    throw new Error(`REDIS_URL must be redis:// or rediss://, not ${parsed.protocol}`);
  }
  const db = parsed.pathname.replace(/^\//u, '');
  return {
    host: parsed.hostname,
    port: parsed.port === '' ? 6379 : Number(parsed.port),
    ...(parsed.username === '' ? {} : { username: decodeURIComponent(parsed.username) }),
    ...(parsed.password === '' ? {} : { password: decodeURIComponent(parsed.password) }),
    ...(db === '' ? {} : { db: Number(db) }),
    ...(parsed.protocol === 'rediss:' ? { tls: {} } : {}),
    maxRetriesPerRequest: null,
  };
}
