/** The topic list both consoles show, from the catalogue (P91c · `INT-1`). */

import { WEBHOOK_TOPICS, WEBHOOK_TOPIC_RULES } from '@jeiger/contracts';

export interface WebhookTopicView {
  readonly topic: string;
  readonly description: string;
  readonly fields: string[];
}

export function webhookTopicViews(): WebhookTopicView[] {
  return WEBHOOK_TOPICS.map((topic) => ({
    topic,
    description: WEBHOOK_TOPIC_RULES[topic].description,
    fields: [...WEBHOOK_TOPIC_RULES[topic].fields],
  }));
}
