/**
 * `EVENT_AI_DRAFTER` — feature map §11's "AI generation" of an event draft
 * (`EVT-3`).
 *
 * The capability is `event.ai_generate`, a quota §29 sells. P43 shipped the
 * route, its gate and this port with a binding that answered **"not
 * implemented"**, so the OpenAPI contract, the client and the plan matrix
 * could all be built against the real shape; **P84a replaced the binding**
 * with `AiEventDrafter` and added no route, which is what the seam was for.
 *
 * `UnavailableEventAiDrafter` stays, because the shape it exists to keep
 * honest has not changed: a drafter **throws** rather than returning an empty
 * draft, because `EntitlementInterceptor` releases a consumed allowance only
 * when the handler throws, and a 200 with nothing in it would charge somebody
 * one of their monthly generations for no generation.
 */

import { Injectable } from '@nestjs/common';
import type { EventAiDraft as ContractEventAiDraft } from '@jeiger/contracts';

import { EventRejectedError } from '../event-errors.js';

/** What an organizer asks for: one sentence about the event, and who asked. */
export interface EventAiDraftRequest {
  readonly prompt: string;
  readonly userId: string;
}

/** The fields the create form is filled from. `EventAiDraft` in contracts. */
export type EventAiDraft = ContractEventAiDraft;

export interface EventAiDrafter {
  draft(request: EventAiDraftRequest): Promise<EventAiDraft>;
}

export const EVENT_AI_DRAFTER = Symbol.for('jeiger:event:ai-drafter');

/**
 * The binding P43 shipped, replaced by `AiEventDrafter` at P84a.
 *
 * Kept, because it is the honest stand-in wherever a drafter must exist and
 * cannot work — a composition root with no `AiModule`, and the controller
 * tests, which assert the throw the quota depends on without booting an
 * engine. See the header for why every drafter throws.
 */
@Injectable()
export class UnavailableEventAiDrafter implements EventAiDrafter {
  async draft(): Promise<EventAiDraft> {
    throw new EventRejectedError('not_implemented', 'AI event drafting is not available yet.', {
      pending: 'P84',
    });
  }
}
