/**
 * `modules/notification` — the PDD §12 delivery engine (`NOT-1`).
 *
 * `@Global()` for the reason `ConfigModule` and `FlagsModule` are: every module
 * from P10 onward announces something, and making each of them import this one
 * would be twenty-seven identical import lines expressing nothing. It exports
 * two ports and nothing else — the one-method `NotificationSender`
 * (`NotificationsService`), and `VoiceOtpService`, whose single method places
 * the `AUTH-2` spoken-code call. Neither lets a module reach a template row, a
 * preference or a provider.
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
import { AdminNotificationTemplatesController } from './admin-notification-templates.controller.js';
import {
  IsAudienceRuleConstraint,
  IsDelayPolicyConstraint,
  IsFrequencyCapConstraint,
  IsLocaleConstraint,
  IsTemplateKeyConstraint,
  IsThrottleRuleConstraint,
} from './dto/notifications.dto.js';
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
import { NotificationsService } from './notifications.service.js';
import { ThrottleGate } from './pipeline/throttle.js';
import { PreferencesService } from './preferences.service.js';
import { SuppressionService } from './suppression.service.js';
import { CHANNEL_QUEUE_NAMES } from './processors/channel-queues.js';
import { DispatchProcessor } from './processors/dispatch.processor.js';
import { EmailProcessor } from './processors/email.processor.js';
import { InboxProcessor } from './processors/inbox.processor.js';
import { PushProcessor } from './processors/push.processor.js';
import { SmsProcessor } from './processors/sms.processor.js';
import { BrevoEmailAdapter } from './providers/brevo-email.adapter.js';
import { ConsoleSmsAdapter } from './providers/console-sms.adapter.js';
import { EmailProviderRegistry } from './providers/email-provider.registry.js';
import { PushAdapter } from './providers/push.adapter.js';
import { SendGridEmailAdapter } from './providers/sendgrid-email.adapter.js';
import { SmsProviderRegistry } from './providers/sms-provider.registry.js';
import { SmtpEmailAdapter } from './providers/smtp-email.adapter.js';
import { TwilioAdapter } from './providers/twilio-sms.adapter.js';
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
        AdminNotificationTemplatesController,
        UnsubscribeController,
      ],
      providers: [
        NotificationsService,
        TemplateStore,
        PreferencesService,
        SuppressionService,
        InboxService,
        NotificationLogService,
        NotificationMetrics,
        // `AUTH-6`: registers this module's tables with the data-rights
        // registry in its own `onModuleInit`. Present in both deployables,
        // because the erasure and export jobs run in `api-worker` and the
        // registry they fan out over is built from whatever that process
        // instantiated.
        NotificationDataRightsContributor,

        // The throttle counters run on the `cache` connection: they are short
        // request/response commands, not queue or stream traffic.
        {
          provide: ThrottleGate,
          inject: [REDIS_TOKENS.cache],
          useFactory: (redis: RedisCounter) => new ThrottleGate(redis),
        },

        SmtpEmailAdapter,
        SendGridEmailAdapter,
        BrevoEmailAdapter,
        TwilioAdapter,
        ConsoleSmsAdapter,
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
          ],
          useFactory: (
            env: EnvService,
            config: ConfigStore,
            metrics: NotificationMetrics,
            smtp: SmtpEmailAdapter,
            sendgrid: SendGridEmailAdapter,
            brevo: BrevoEmailAdapter,
          ) => new EmailProviderRegistry(env, config, metrics, [smtp, sendgrid, brevo]),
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
      exports: [NotificationsService, VoiceOtpService],
    };
  }
}
