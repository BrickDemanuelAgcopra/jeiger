/**
 * `MESSAGE_REVIEW` — Review Before You Send, for the other module that carries
 * a person's words to another person before a chat exists: the dating Note
 * (feature map §15 "Notes … Review-Before-Send"; P71 · TASK-071).
 *
 * The ninth seam this module exports. A port rather than the service so the
 * caller sees one method and a verdict, never the model, the prompt or the
 * rules — and so a Note and a chat message are judged by the same decision.
 */

import type { MessageReviewInput, MessageReviewVerdict } from './message-review.service.js';

export type { MessageReviewInput, MessageReviewVerdict } from './message-review.service.js';

export interface MessageReviewPort {
  review(input: MessageReviewInput): Promise<MessageReviewVerdict>;
}

export const MESSAGE_REVIEW = Symbol.for('jeiger:social:message-review');
