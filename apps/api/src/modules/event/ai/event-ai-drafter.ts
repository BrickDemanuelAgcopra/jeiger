/**
 * `EVENT_AI_DRAFTER` — feature map §11's "AI generation" of an event draft
 * (`EVT-3`), as a seam and nothing more.
 *
 * The capability is `event.ai_generate`, a quota §29 sells, and the generation
 * itself is P84's: prompts, guardrails and the provider sit behind
 * `modules/ai`'s abstraction, which is not given an event prompt until then.
 * What ships now is the route, its gate, and a port whose only binding answers
 * **"not implemented"** — so the OpenAPI contract, the client and the plan
 * matrix can all be built against the real shape, and P84 replaces a provider
 * binding rather than adding a route.
 *
 * The unavailable drafter **throws**, rather than returning an empty draft, for
 * a reason that matters to the quota: `EntitlementInterceptor` releases a
 * consumed allowance only when the handler throws, and a 200 with nothing in it
 * would charge somebody one of their monthly generations for no generation.
 */

import { Injectable } from '@nestjs/common';

import { EventRejectedError } from '../event-errors.js';

/** What an organizer asks for. Free text today; P84 decides the structure. */
export interface EventAiDraftRequest {
  readonly prompt: string;
  readonly userId: string;
}

/** What P84 will return: the fields the create form is filled from. */
export interface EventAiDraft {
  readonly title: string;
  readonly description: string;
}

export interface EventAiDrafter {
  draft(request: EventAiDraftRequest): Promise<EventAiDraft>;
}

export const EVENT_AI_DRAFTER = Symbol.for('jeiger:event:ai-drafter');

/** The only binding until P84. See the header for why it throws. */
@Injectable()
export class UnavailableEventAiDrafter implements EventAiDrafter {
  async draft(): Promise<EventAiDraft> {
    throw new EventRejectedError('not_implemented', 'AI event drafting is not available yet.', {
      pending: 'P84',
    });
  }
}
