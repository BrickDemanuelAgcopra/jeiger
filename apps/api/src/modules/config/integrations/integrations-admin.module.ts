/**
 * The provider registry's console (P91c · `INT-1`) — `api-core` only. It needs
 * identity's `CREDENTIAL_VAULT` (global) to seal a credential, which is why it
 * is not part of `IntegrationRegistryModule`: `notification-worker` loads the
 * registry and not identity.
 */

import { Module } from '@nestjs/common';

import { AdminIntegrationsController } from './admin-integrations.controller.js';
import { IntegrationAdminService } from './integration-admin.service.js';

@Module({
  controllers: [AdminIntegrationsController],
  providers: [IntegrationAdminService],
})
export class IntegrationsAdminModule {}
