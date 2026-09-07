/**
 * Which queue a channel's jobs travel on (PDD §12: "BullMQ queues per channel").
 *
 * A total mapping rather than a template string, so the compiler proves that
 * every channel has a queue and that every name is one `QUEUE_NAMES` declares. A
 * `` `notification-${channel}` `` would type-check against `string` and produce
 * a queue nothing drains the day a channel is renamed — which looks exactly like
 * a worker that is down.
 */

import type { NotificationChannel } from '@jeiger/contracts';

import type { QueueName } from '../../../infra/queue/queue.constants.js';

const QUEUE_BY_CHANNEL = {
  email: 'notification-email',
  sms: 'notification-sms',
  push: 'notification-push',
  inbox: 'notification-inbox',
} as const satisfies Record<NotificationChannel, QueueName>;

export function channelQueueName(channel: NotificationChannel): QueueName {
  return QUEUE_BY_CHANNEL[channel];
}

/** Every channel queue, for tests and for the ops console's depth panel. */
export const CHANNEL_QUEUE_NAMES: readonly QueueName[] = Object.values(QUEUE_BY_CHANNEL);
