/**
 * Cassandra — the high-write time series half of the data model (PDD §5.1).
 *
 * Global, because `dating` (swipes), `feed` (impressions), `social` (messages),
 * `game` (the immutable RPS log), `notification` and `analytics` all write here.
 */

import { Global, Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';

import { CassandraHealthIndicator } from './cassandra.health.js';
import { CassandraService } from './cassandra.service.js';

@Global()
@Module({
  imports: [TerminusModule],
  providers: [CassandraService, CassandraHealthIndicator],
  exports: [CassandraService, CassandraHealthIndicator],
})
export class CassandraModule {}
