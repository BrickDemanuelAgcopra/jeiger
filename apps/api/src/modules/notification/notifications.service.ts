/**
 * `NotificationsService.trigger()` — the front door of the PDD §12 pipeline
 * (`NOT-1`).
 *
 * Every module from P10 onward announces things through this one method. What it
 * does synchronously is deliberately small: validate the trigger against the
 * catalogue, mint one `notificationId`, and enqueue **one dispatch job**. The
 * caller is usually inside a request or a transaction, and resolving templates,
 * checking preferences and rendering MJML there would put an SMTP handshake on
 * the path of a checkout.
 *
 * ```
 * trigger()  ──▶ [notification] ──▶ DispatchProcessor
 *                                     │ template lookup   (TemplateStore)
 *                                     │ audience          (matchesAudience)
 *                                     │ preference        (PreferencesService)
 *                                     │ suppression       (SuppressionService)
 *                                     │ localization      (locale ladder)
 *                                     │ render            (Handlebars → MJML)
 *                                     │ channel fan-out
 *                                     ▼ delay             (planDelay)
 *                             [notification-email|sms|push|inbox]
 *                                     ▼ throttle          (ThrottleGate)
 *                                     ▼ provider adapter
 *                                     ▼ delivery log      (Cassandra)
 * ```
 *
 * **Validation happens here, at the boundary, and nowhere later.** An
 * uncatalogued key or a missing variable is the caller's bug, and it is worth a
 * synchronous throw the caller's own test will catch — rather than a job that
 * fails five times in a worker at three in the morning, blaming the queue for a
 * typo in a module.
 *
 * **The trigger's `idempotencyKey` is the dispatch job's id.** ADR-003 makes
 * every domain-event consumer at-least-once, so the module reacting to
 * `event.confirmed` will hand the same key twice sooner or later, and BullMQ
 * refusing the second is what makes that one email instead of two.
 */

import { Injectable, Logger } from '@nestjs/common';
import { notificationTemplate } from '@jeiger/contracts';

import { QueueService } from '../../infra/queue/queue.service.js';
import { NotificationMetrics } from './notification-metrics.js';
import { newNotificationId } from './notification-log.service.js';
import {
  TemplateNotCataloguedError,
  TemplateVariablesMissingError,
  type NotificationSender,
  type NotificationTrigger,
  type TriggerResult,
} from './notification.types.js';

/** The dispatch job's payload: the trigger, plus the id every line shares. */
export interface DispatchJob {
  readonly notificationId: string;
  readonly trigger: NotificationTrigger;
}

/** The job name on the `notification` queue. One name, so the processor is total. */
export const DISPATCH_JOB_NAME = 'dispatch';

@Injectable()
export class NotificationsService implements NotificationSender {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly queues: QueueService,
    private readonly metrics: NotificationMetrics,
  ) {}

  async trigger(trigger: NotificationTrigger): Promise<TriggerResult> {
    const definition = notificationTemplate(trigger.templateKey);
    if (definition === undefined) throw new TemplateNotCataloguedError(trigger.templateKey);

    assertVariables(definition.key, definition.variables, trigger.variables);

    const notificationId = newNotificationId();

    // A trigger with no recipients is not an error — an audience that resolved
    // to nobody is a normal outcome for a broadcast — but it is not work either,
    // so it never reaches the queue.
    if (trigger.recipients.length === 0) {
      this.logger.debug(`${definition.key} triggered with no recipients; nothing enqueued`);
      this.metrics.recordTrigger(definition.key, 0);
      return { notificationId, enqueued: 0 };
    }

    await this.queues.add<DispatchJob>(
      'notification',
      DISPATCH_JOB_NAME,
      { notificationId, trigger },
      trigger.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: `notif:${trigger.idempotencyKey}` },
    );

    this.metrics.recordTrigger(definition.key, trigger.recipients.length);
    return { notificationId, enqueued: trigger.recipients.length };
  }
}

/**
 * Every variable the catalogue declares must be present and not nullish.
 *
 * Present-but-null counts as missing: Handlebars in `strict` mode accepts a null
 * and renders an empty string, which is exactly the "Your code is ." failure the
 * strict mode was turned on to prevent.
 */
export function assertVariables(
  templateKey: string,
  required: readonly string[],
  supplied: Readonly<Record<string, unknown>> | undefined,
): void {
  const missing = required.filter(
    (name) => supplied?.[name] === undefined || supplied[name] === null,
  );
  if (missing.length > 0) throw new TemplateVariablesMissingError(templateKey, missing);
}
