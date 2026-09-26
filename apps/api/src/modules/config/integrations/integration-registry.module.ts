/**
 * The provider registry's runtime half (P91c · `INT-1`; ADR-120), imported by
 * `ConfigModule` so every composition root that has `ConfigStore` has
 * `IntegrationRegistry` too — the email registry runs in
 * `notification-worker`, the geocoder and CAPTCHA in `api-core`, AI in
 * `api-core`, `api-worker` and the indexer. `@Global()` for `ConfigModule`'s
 * reason: four modules inject it and none should import anything to do so.
 *
 * It depends on nothing outside `infra` and `ConfigStore`. The console
 * (`IntegrationsAdminModule`) is separate because it needs identity's
 * `CREDENTIAL_VAULT`, which `notification-worker` does not load.
 */

import { Global, Module } from '@nestjs/common';

import { IntegrationDataRightsContributor } from './integration-data-rights.contributor.js';
import { IntegrationRegistry } from './integration-registry.service.js';
import { IntegrationStore } from './integration.store.js';

@Global()
@Module({
  providers: [IntegrationStore, IntegrationRegistry, IntegrationDataRightsContributor],
  exports: [IntegrationStore, IntegrationRegistry],
})
export class IntegrationRegistryModule {}
