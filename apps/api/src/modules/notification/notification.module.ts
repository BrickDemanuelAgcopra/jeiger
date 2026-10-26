/**
 * `modules/notification` — the PDD §12 delivery engine (`NOT-1`).
 *
 * `@Global()` for the reason `ConfigModule` and `FlagsModule` are: every module
 * from P10 onward announces something, and making each of them import this one
 * would be twenty-seven identical import lines expressing nothing. It exports
 * two ports and a registry — the one-method `NotificationSender`
 * (`NotificationsService`), `VoiceOtpService`, whose single method places the
 * `AUTH-2` spoken-code call, and (P88a) `BroadcastAudienceRegistry`, where the
 * owners of a group's and an event's people answer who an organizer broadcast
 * reaches. None lets a module reach a template row, a preference or a provider.
 *
 * `VoiceOtpService` is the one synchronous thing this module offers, and it is
 * deliberate rather than an exception being made: a user pressing "call me
 * instead" is waiting for the answer, so a queued job would tell them nothing.
 * Its file explains why it is not a fifth channel.
 *
 * **`forRoot({ processors })` is the split between the two deployables.** PDD
 * §16 makes `notification-worker` a deployable of its own precisely so that
 * delivery does not happen inside `api-core`, and this is where that is
 * enforced:
 *
 *  - `AppModule` imports it with `processors: false` — the services, the
 *    controllers and `NotificationsService.trigger`, which only enqueues;
 *  - `NotificationWorkerModule` imports it with `processors: true` — the same
 *    graph plus the five `@Processor()` classes and the `BullModule.registerQueue`
 *    that makes them run.
 *
 * That `registerQueue` is load-bearing and easy to miss: `BullModule.forRootAsync`
 * registers only the *shared configuration*, while `registerQueue` is what pulls
 * in `BullModule`'s core module — the explorer that discovers `@Processor()`
 * classes and constructs a BullMQ `Worker` for each. Without it the processors
 * are ordinary providers, every job stays `waiting` forever, and nothing says so.
 * `notification-pipeline.integration.test.ts` is what proves the workers really
 * drain, which is why it sends a real email rather than asserting a mock.
 *
 * `EmailProviderRegistry` is built by a factory rather than by constructor
 * injection because its last argument is a *list* of adapters, and a list is not
 * a DI token. Writing it out here also makes the order visible in one place: the
 * array is the set of adapters that exist, and
 * `notification.email_provider_order` is the order they are tried in.
 */

import { BullModule } from '@nestjs/bullmq';
import { Global, Module, type DynamicModule, type Provider } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { EnvService } from '../../env/env.service.js';
import { REDIS_TOKENS } from '../../infra/redis/redis.constants.js';
import type { RedisCounter } from '../../infra/redis/redis.types.js';
import { ConfigStore } from '../config/config-store.service.js';
import { IntegrationRegistry } from '../config/integrations/integration-registry.service.js';
import { AdminNotificationTemplatesController } from './admin-notification-templates.controller.js';
import { BroadcastAudienceRegistry } from './broadcasts/broadcast-audience.registry.js';
import { SegmentRuleRegistry } from './broadcasts/segments/segment-rule.registry.js';
import { InboundSmsRegistry } from './inbound/inbound-sms.registry.js';
import { TelnyxInboundController } from './inbound/telnyx-inbound.controller.js';
import {
  IsAudienceRuleConstraint,
  IsDelayPolicyConstraint,
  IsFrequencyCapConstraint,
  IsLocaleConstraint,
  IsTemplateKeyConstraint,
  IsThrottleRuleConstraint,
} from './dto/notifications.dto.js';
import { DeviceTokenRow } from './devices/device-token.entity.js';
import { DeviceTokenService } from './devices/device-token.service.js';
import { DeviceTokenStore } from './devices/device-token.store.js';
import { MeDevicesController } from './devices/me-devices.controller.js';
import { InboxItemRow } from './entities/inbox-item.entity.js';
import { NotificationPreferenceRow } from './entities/notification-preference.entity.js';
import { NotificationTemplate } from './entities/notification-template.entity.js';
import { SuppressionEntry } from './entities/suppression-entry.entity.js';
import { InboxService } from './inbox.service.js';
import { MeNotificationPreferencesController } from './me-notification-preferences.controller.js';
import { MeNotificationsController } from './me-notifications.controller.js';
import { NotificationDataRightsContributor } from './notification-data-rights.contributor.js';
import { NotificationLogService } from './notification-log.service.js';
import { NotificationMetrics } from './notification-metrics.js';
import { PUSH_TOKEN_DIRECTORY } from './notification.constants.js';
import { NotificationsService } from './notifications.service.js';
import { ThrottleGate } from './pipeline/throttle.js';
import { PreferencesService } from './preferences.service.js';
import { SuppressionService } from './suppression.service.js';
import { EMAIL_SUPPRESSIONS, EmailSuppressions } from './email-suppressions.port.js';
import { SesEventsController } from './ses-events/ses-events.controller.js';
import { SesEventsService } from './ses-events/ses-events.service.js';
import { FetchSnsHttp, SNS_HTTP } from './ses-events/sns-http.js';
import { CHANNEL_QUEUE_NAMES } from './processors/channel-queues.js';
import { DispatchProcessor } from './processors/dispatch.processor.js';
import { EmailProcessor } from './processors/email.processor.js';
import { InboxProcessor } from './processors/inbox.processor.js';
import { PushProcessor } from './processors/push.processor.js';
import { SmsProcessor } from './processors/sms.processor.js';
import { ApnsPushAdapter } from './providers/apns-push.adapter.js';
import { BrevoEmailAdapter } from './providers/brevo-email.adapter.js';
import { ConsoleSmsAdapter } from './providers/console-sms.adapter.js';
import { EmailProviderRegistry } from './providers/email-provider.registry.js';
import { FcmPushAdapter } from './providers/fcm-push.adapter.js';
import { PushAdapter } from './providers/push.adapter.js';
import { SendGridEmailAdapter } from './providers/sendgrid-email.adapter.js';
import { SmsProviderRegistry } from './providers/sms-provider.registry.js';
import { SmtpEmailAdapter } from './providers/smtp-email.adapter.js';
import { TelnyxAdapter } from './providers/telnyx-sms.adapter.js';
import { TemplateStore } from './template-store.service.js';
import { VoiceOtpService } from './providers/voice-otp.service.js';
import { UnsubscribeController } from './unsubscribe.controller.js';

/** The dispatch queue plus the four channel queues, in the order they are used. */
export const NOTIFICATION_QUEUE_NAMES = ['notification', ...CHANNEL_QUEUE_NAMES] as const;

/** The processors, and therefore the classes only the worker instantiates. */
const PROCESSORS: Provider[] = [
  DispatchProcessor,
  EmailProcessor,
  SmsProcessor,
  PushProcessor,
  InboxProcessor,
];

export interface NotificationModuleOptions {
  /**
   * Whether this process *delivers*, or only triggers.
   *
   * True in `notification-worker`; false in `api-core`, which enqueues from a
   * request and must not hold an SMTP pool or five BullMQ workers open.
   */
  readonly processors: boolean;
}

@Global()
@Module({})
export class NotificationModule {
  static forRoot(options: NotificationModuleOptions): DynamicModule {
    return {
      module: NotificationModule,
      imports: [
        TypeOrmModule.forFeature([
          NotificationTemplate,
          NotificationPreferenceRow,
          SuppressionEntry,
          InboxItemRow,
          DeviceTokenRow,
        ]),
        // See the header: this is what registers BullModule's explorer, and the
        // explorer is what turns a `@Processor()` provider into a running worker.
        ...(options.processors
          ? [BullModule.registerQueue(...NOTIFICATION_QUEUE_NAMES.map((name) => ({ name })))]
          : []),
      ],
      controllers: [
        MeNotificationsController,
        MeNotificationPreferencesController,
        // `NOT-1`, P34: where a push goes. In `api-core` as well as the worker,
        // because registration is a request from a phone and delivery is a job.
        MeDevicesController,
        AdminNotificationTemplatesController,
        UnsubscribeController,
        TelnyxInboundController,
        SesEventsController,
      ],
      providers: [
        NotificationsService,
        TemplateStore,
        PreferencesService,
        SuppressionService,
        SesEventsService,
        FetchSnsHttp,
        { provide: SNS_HTTP, useExisting: FetchSnsHttp },
        EmailSuppressions,
        { provide: EMAIL_SUPPRESSIONS, useExisting: EmailSuppressions },
        InboxService,
        NotificationLogService,
        NotificationMetrics,
        // `AUTH-6`: registers this module's tables with the data-rights
        // registry in its own `onModuleInit`. Present in both deployables,
        // because the erasure and export jobs run in `api-worker` and the
        // registry they fan out over is built from whatever that process
        // instantiated.
        NotificationDataRightsContributor,
        // P88a · `NOT-1`: where a group's and an event's owners register who a
        // broadcast reaches. Here, with no dependencies, so every process that
        // instantiates a contributor resolves it; the service that reads it is
        // `BroadcastModule`'s, which only api-core and api-worker import.
        BroadcastAudienceRegistry,
        // P100e · `NET-1`: where the owners of a segment rule's rows register
        // the rule, on the same terms.
        SegmentRuleRegistry,
        InboundSmsRegistry,

        // The throttle counters run on the `cache` connection: they are short
        // request/response commands, not queue or stream traffic.
        {
          provide: ThrottleGate,
          inject: [REDIS_TOKENS.cache],
          useFactory: (redis: RedisCounter) => new ThrottleGate(redis),
        },

        // `NOT-1`, P34 — the push channel's addresses. The store and the
        // service are in both deployables: `api-core` registers a device from
        // `/me/devices`, and the worker reads the same rows at dispatch and
        // prunes the ones a vendor rejects.
        DeviceTokenStore,
        DeviceTokenService,
        { provide: PUSH_TOKEN_DIRECTORY, useExisting: DeviceTokenService },

        SmtpEmailAdapter,
        SendGridEmailAdapter,
        BrevoEmailAdapter,
        TelnyxAdapter,
        ConsoleSmsAdapter,
        // Two transports behind one fan-out: the *device* chooses the vendor,
        // so unlike email these are not interchangeable and there is no
        // registry to fail over between them.
        FcmPushAdapter,
        ApnsPushAdapter,
        PushAdapter,
        {
          provide: EmailProviderRegistry,
          inject: [
            EnvService,
            ConfigStore,
            NotificationMetrics,
            SmtpEmailAdapter,
            SendGridEmailAdapter,
            BrevoEmailAdapter,
            IntegrationRegistry,
          ],
          useFactory: (
            env: EnvService,
            config: ConfigStore,
            metrics: NotificationMetrics,
            smtp: SmtpEmailAdapter,
            sendgrid: SendGridEmailAdapter,
            brevo: BrevoEmailAdapter,
            integrations: IntegrationRegistry,
          ) =>
            new EmailProviderRegistry(env, config, metrics, [smtp, sendgrid, brevo], integrations),
        },
        SmsProviderRegistry,
        VoiceOtpService,

        ...(options.processors ? PROCESSORS : []),

        // Registered as providers so `class-validator`'s container can resolve
        // them, as in `ConfigModule` and `FlagsModule`.
        IsTemplateKeyConstraint,
        IsLocaleConstraint,
        IsDelayPolicyConstraint,
        IsAudienceRuleConstraint,
        IsFrequencyCapConstraint,
        IsThrottleRuleConstraint,
      ],
      exports: [
        NotificationsService,
        VoiceOtpService,
        BroadcastAudienceRegistry,
        SegmentRuleRegistry,
        InboundSmsRegistry,
        EMAIL_SUPPRESSIONS,
      ],
    };
  }
}
