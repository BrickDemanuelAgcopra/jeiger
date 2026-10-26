/**
 * `modules/ai/receptionist` — the AI Receptionist / Host phone system (P99a ·
 * `AIP-1`; feature map §23; ADR-133).
 *
 * **Why under `ai`.** PDD §4 gives no module a phone line; `ai` owns "speech"
 * and `AI-1` administers "receptionist" (§40 AI ▸ Receptionist/Host). It is its
 * own Nest module rather than part of the `@Global()` `AiModule`, because
 * `AiModule` is a platform seam exporting one port and this is a product with
 * controllers, tables and a queue — and it reaches the engine only through
 * `AI_ENGINE`, exactly as every other caller does (PRD §12 q890).
 *
 * **What it depends on** is all `@Global()` or a port: `SERVICE_PROVIDERS`,
 * `BUSINESS_QA` and `BUSINESS_OPEN_STATE` (business), `EntitlementResolver`,
 * `RbacService`, `ConfigStore`, `CONTACT_VAULT`, `NotificationsService`,
 * `QueueService`, and the `ReceptionistSkillRegistry` the `AiModule` provides
 * so a skill's owner (P99b: restaurant) registers without importing this.
 *
 * In `api-core` (the dashboard routes and the voice webhooks) and `api-worker`
 * (so erasure reaches it, and for `ReceptionistJobsModule`).
 */

import { Module } from '@nestjs/common';

import { AdminReceptionistController } from './admin-receptionist.controller.js';
import { ReceptionistAccess } from './receptionist-access.service.js';
import { ReceptionistAnalyticsSource } from './receptionist-analytics.source.js';
import { ReceptionistCallLogService } from './receptionist-call-log.service.js';
import { ReceptionistCallService } from './receptionist-call.service.js';
import { ReceptionistController } from './receptionist.controller.js';
import { ReceptionistDataRightsContributor } from './receptionist-data-rights.contributor.js';
import { ReceptionistRecordsService } from './receptionist-records.service.js';
import { ReceptionistSettingsService } from './receptionist-settings.service.js';
import { ReceptionistStore } from './receptionist.store.js';
import { ReceptionistWebhookController } from './receptionist-webhook.controller.js';
import { TelephonyRegistry } from './telephony/telephony.port.js';
import { TelnyxVoiceAdapter } from './telephony/telnyx-voice.adapter.js';

@Module({
  controllers: [ReceptionistController, ReceptionistWebhookController, AdminReceptionistController],
  providers: [
    ReceptionistStore,
    TelephonyRegistry,
    // Registers itself with `TelephonyRegistry` in `onModuleInit`.
    TelnyxVoiceAdapter,
    ReceptionistAccess,
    ReceptionistSettingsService,
    ReceptionistCallService,
    ReceptionistCallLogService,
    ReceptionistRecordsService,
    // Registered into their registries in `onModuleInit`; injected by nothing.
    ReceptionistAnalyticsSource,
    ReceptionistDataRightsContributor,
  ],
  // P101d · `TelephonyRegistry` for the ads module's call-tracking numbers (ADR-144).
  exports: [ReceptionistRecordsService, TelephonyRegistry],
})
export class ReceptionistModule {}
