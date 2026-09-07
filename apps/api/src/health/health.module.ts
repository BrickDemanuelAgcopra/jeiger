/**
 * Terminus health checks.
 *
 * The four store indicators are provided by their own `@Global()` modules in
 * `src/infra`, so this module only has to import `TerminusModule` for the
 * `HealthCheckService` the controller composes them with.
 */

import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';

import { HealthController } from './health.controller.js';

@Module({
  imports: [TerminusModule],
  controllers: [HealthController],
})
export class HealthModule {}
