/**
 * A real `HealthIndicatorService` for indicator unit tests.
 *
 * It has no dependencies of its own — it is a builder for the
 * `{ key: { status } }` result shape — so constructing it directly gives the
 * genuine `attempt` / `withTimeout` / `cacheFor` behaviour rather than a mock
 * of it. A fake here would only prove the fake works.
 *
 * A fresh instance per test, because `cacheFor` shares results across calls on
 * the same instance and a second assertion would otherwise read the first one's
 * answer.
 */

import { HealthIndicatorService } from '@nestjs/terminus';

export function healthIndicatorService(): HealthIndicatorService {
  return new HealthIndicatorService();
}
