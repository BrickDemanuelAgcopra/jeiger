/**
 * Owns the lifetime of the three Redis connections.
 *
 * The connections are exposed to the rest of the app one token at a time
 * (`@InjectRedis('cache')`), but *closing* them is one concern, and a provider
 * that hands out a socket without also being responsible for shutting it down
 * is how a SIGTERM drain turns into a hung pod.
 */

import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';

import { EnvService } from '../../env/env.service.js';
import { REDIS_ROLES, type RedisRole } from './redis.constants.js';
import { redisOptionsFor } from './redis.factory.js';

@Injectable()
export class RedisRegistry implements OnApplicationShutdown {
  private readonly logger = new Logger(RedisRegistry.name);
  private readonly connections: ReadonlyMap<RedisRole, Redis>;

  constructor(env: EnvService) {
    const url = env.get('REDIS_URL');
    const serviceName = env.get('OTEL_SERVICE_NAME');

    this.connections = new Map(
      REDIS_ROLES.map((role) => [role, this.create(role, url, serviceName)]),
    );
  }

  get(role: RedisRole): Redis {
    const connection = this.connections.get(role);
    /* c8 ignore next 3 -- the map is built from REDIS_ROLES, so this is unreachable;
       it exists because `Map#get` is typed as possibly-undefined and silently
       returning one would surface as a confusing error inside ioredis. */
    if (!connection) {
      throw new Error(`No Redis connection registered for role "${role}"`);
    }
    return connection;
  }

  /**
   * `quit()` sends `QUIT` and lets in-flight commands finish, which is what the
   * SIGTERM drain window `bootstrap.ts` enables is for. A connection that never
   * came up rejects instead, so the result is settled rather than awaited for
   * its value.
   */
  async onApplicationShutdown(): Promise<void> {
    await Promise.allSettled(
      [...this.connections.values()].map(async (connection) => connection.quit()),
    );
    this.logger.log('Redis connections closed');
  }

  private create(role: RedisRole, url: string, serviceName: string): Redis {
    const connection = new Redis(url, redisOptionsFor(role, serviceName));

    // ioredis emits `error` on every failed reconnection attempt. With no
    // listener that is an unhandled 'error' event, which terminates the
    // process — so a Redis restart would take every API pod down with it.
    connection.on('error', (error: Error) => {
      this.logger.warn(`Redis (${role}) connection error: ${error.message}`);
    });

    return connection;
  }
}
