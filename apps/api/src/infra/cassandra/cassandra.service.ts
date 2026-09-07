/**
 * One `cassandra-driver` client per keyspace (ADR-002).
 *
 * Separate clients rather than one client with `USE`: prepared-statement caches
 * are per client and per keyspace, and a single client switching keyspaces
 * re-prepares on every switch. It also keeps the credentials story honest —
 * when the roles are split per deployable (PDD §16), only the client that needs
 * `jeiger_game` carries a credential for it.
 *
 * Like the other stores, connecting is attempted at bootstrap and *not* allowed
 * to fail boot; readiness is what gates traffic.
 */

import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Client, types } from 'cassandra-driver';

import { EnvService } from '../../env/env.service.js';
import { CassandraKeyspaceClient } from './cassandra-keyspace.client.js';
import {
  CASSANDRA_KEYSPACE_ENV_KEYS,
  CASSANDRA_KEYSPACES,
  type CassandraKeyspace,
} from './cassandra.constants.js';

/**
 * Keyspace names are interpolated into CQL — CQL cannot bind an identifier —
 * so they are validated against Cassandra's own identifier grammar before use.
 * They come from `ApiEnv`, not from a request, but a deployment typo should
 * fail here rather than inside a statement.
 */
const KEYSPACE_NAME = /^[a-z][a-z0-9_]{0,47}$/u;

export function assertValidKeyspaceName(name: string): string {
  if (!KEYSPACE_NAME.test(name)) {
    throw new Error(
      `"${name}" is not a valid Cassandra keyspace name (lower-case letter, then letters, digits or underscores).`,
    );
  }
  return name;
}

@Injectable()
export class CassandraService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(CassandraService.name);
  private readonly clients: ReadonlyMap<CassandraKeyspace, Client>;
  private readonly wrappers: ReadonlyMap<CassandraKeyspace, CassandraKeyspaceClient>;

  constructor(env: EnvService) {
    this.clients = new Map(
      CASSANDRA_KEYSPACES.map((keyspace) => [keyspace, this.createClient(keyspace, env)]),
    );
    this.wrappers = new Map(
      [...this.clients].map(([keyspace, client]) => [
        keyspace,
        new CassandraKeyspaceClient(client, client.keyspace),
      ]),
    );
  }

  /** The prepared-statement-only client for one keyspace. */
  for(keyspace: CassandraKeyspace): CassandraKeyspaceClient {
    const wrapper = this.wrappers.get(keyspace);
    /* c8 ignore next 3 -- unreachable: the map is built from CASSANDRA_KEYSPACES. */
    if (!wrapper) {
      throw new Error(`No Cassandra client registered for keyspace "${keyspace}"`);
    }
    return wrapper;
  }

  /**
   * The raw driver client. Only the CQL migration runner and the health
   * indicator use it; domain code uses {@link for} instead.
   */
  driverFor(keyspace: CassandraKeyspace): Client {
    const client = this.clients.get(keyspace);
    /* c8 ignore next 3 -- unreachable, as above. */
    if (!client) {
      throw new Error(`No Cassandra client registered for keyspace "${keyspace}"`);
    }
    return client;
  }

  async onApplicationBootstrap(): Promise<void> {
    const results = await Promise.allSettled(
      [...this.clients].map(async ([keyspace, client]) => {
        await client.connect();
        return keyspace;
      }),
    );

    const failed = results.filter((result) => result.status === 'rejected');
    if (failed.length === 0) {
      this.logger.log(`Cassandra connected (${CASSANDRA_KEYSPACES.join(', ')})`);
      return;
    }
    this.logger.error(
      `Cassandra is unreachable at boot for ${failed.length} of ${this.clients.size} keyspaces; ` +
        'readiness stays down until it returns.',
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.allSettled([...this.clients.values()].map(async (client) => client.shutdown()));
    this.logger.log('Cassandra connections closed');
  }

  private createClient(keyspace: CassandraKeyspace, env: EnvService): Client {
    const name = assertValidKeyspaceName(env.get(CASSANDRA_KEYSPACE_ENV_KEYS[keyspace]));

    return new Client({
      contactPoints: [...env.get('CASSANDRA_CONTACT_POINTS')],
      localDataCenter: env.get('CASSANDRA_LOCAL_DATACENTER'),
      keyspace: name,
      // PasswordAuthenticator with a per-role credential (CLAUDE.md, Security).
      credentials: {
        username: env.get('CASSANDRA_USERNAME'),
        password: env.get('CASSANDRA_PASSWORD'),
      },
      protocolOptions: { port: env.get('CASSANDRA_PORT') },
      queryOptions: {
        // LOCAL_QUORUM on both sides of a read-modify-write is what makes a
        // multi-node cluster read its own writes. Overridable per call for the
        // few paths (impression counters) where speed beats immediacy.
        consistency: types.consistencies.localQuorum,
      },
      socketOptions: { connectTimeout: 5_000, readTimeout: 12_000 },
    });
  }
}
