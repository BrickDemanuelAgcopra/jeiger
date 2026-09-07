/**
 * Owns the TypeORM `DataSource` and its connection lifecycle.
 *
 * Boot does not fail when PostgreSQL is unreachable. That is a deliberate
 * choice and the same one the other three stores make: a pod that crash-loops
 * on a database blip turns a thirty-second outage into a rolling restart of
 * every replica, and Kubernetes already has the right tool for "cannot serve
 * yet" — the readiness probe. `health.controller.ts` documents the split.
 *
 * `ensureInitialized()` is therefore idempotent and safe to call on a request
 * path: the first caller after the database comes back is the one that
 * reconnects, and concurrent callers share that single attempt rather than
 * opening a pool each.
 */

import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { DataSource } from 'typeorm';

@Injectable()
export class DatabaseService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DatabaseService.name);
  /** The in-flight `initialize()`, so N concurrent callers make one attempt. */
  private pending: Promise<DataSource> | undefined;

  constructor(readonly dataSource: DataSource) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.ensureInitialized();
      this.logger.log('PostgreSQL connection established');
    } catch (error) {
      this.logger.error(
        `PostgreSQL is unreachable at boot; readiness stays down until it returns: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (!this.dataSource.isInitialized) return;
    await this.dataSource.destroy();
    this.logger.log('PostgreSQL connection closed');
  }

  async ensureInitialized(): Promise<DataSource> {
    if (this.dataSource.isInitialized) return this.dataSource;

    this.pending ??= this.dataSource
      .initialize()
      // Resolving with the `DataSource` explicitly rather than with whatever
      // `initialize()` returns: TypeORM happens to return `this`, and a caller
      // relying on that would break silently if it ever stopped.
      .then(() => this.dataSource)
      .finally(() => {
        // Cleared whether it resolved or rejected: on success the
        // `isInitialized` short-circuit above takes over, and on failure the
        // next caller must be allowed to try again rather than await a promise
        // that is already rejected.
        this.pending = undefined;
      });

    return this.pending;
  }
}
