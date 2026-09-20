/**
 * `EVT-3`'s "AI generation": a sentence in, a title and a description out
 * (P84a · `AI-1`; feature map §11; ADR-096).
 *
 * P43 shipped the route, its gate, the DTO, the web form and a port whose only
 * binding threw `{ pending: 'P84' }`. This is that binding — the route does not
 * change and the client does not change, which is what the seam was for.
 *
 * ## It throws, and that is the quota design
 *
 * `POST /events/ai-generate` carries `@Requires('event.ai_generate')`, so
 * `RequiresGuard` has already spent one of the organizer's monthly generations
 * by the time this runs, and `EntitlementInterceptor` gives it back **only if
 * the handler throws**. So every failure here throws: a 200 carrying an empty
 * draft would charge somebody a generation for no generation, which is the
 * reason `UnavailableEventAiDrafter`'s header gave and which still holds.
 *
 * For the same reason the engine call passes `{ consume: false }`. A prompt row
 * whose `feature_key` is `event.ai_generate` — which is the only honest key for
 * it, since §29 sells exactly that — would otherwise have `AiService` spend a
 * *second* unit that nothing ever releases. The route holds the receipt.
 *
 * ## One reason for every failure
 *
 * Switched off, no registered prompt, refused by a gate, too slow, prose
 * instead of JSON, or longer than this deployment will save: all of them are
 * `ai_unavailable` (503). None is a thing the organizer could do differently,
 * and the `qa.rag_prompt_key` posture — collapse them — is what keeps a client
 * from having to render six messages. What is *not* collapsed is a refusal the
 * pipeline itself made: `not_entitled` carries `can()`'s own reason, and the
 * route's own guard will have refused first in every case a person can reach.
 *
 * ## The limits are read, sent, and enforced
 *
 * `event.title_max_length` and `event.description_max_length` go into the
 * prompt as variables *and* bound the answer. An administrator may set the
 * title limit to 40; a model told nothing would cheerfully write 90, the form
 * would be filled with it, and the save would 400 for something the organizer
 * never typed (P83d's rule, in the other direction). Nothing is truncated — a
 * description cut mid-sentence goes out under the model's name.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { parseEventDraft } from '@jeiger/contracts';

import { AI_ENGINE, type AiCallContext, type AiEnginePort } from '../../ai/ai.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { EventRejectedError } from '../event-errors.js';
import type { EventAiDraft, EventAiDrafter, EventAiDraftRequest } from './event-ai-drafter.js';

/** What the organizer is told whichever way it failed. See the header. */
function unavailable(): EventRejectedError {
  return new EventRejectedError(
    'ai_unavailable',
    'A description could not be written just now. Please try again, or write one yourself.',
  );
}

@Injectable()
export class AiEventDrafter implements EventAiDrafter {
  private readonly logger = new Logger(AiEventDrafter.name);

  constructor(
    private readonly config: ConfigStore,
    /*
     * Optional for `QaRagService`'s reason: `EventModule` is also in
     * `indexer.module.ts`, which has no `AiModule`. The indexer never drafts
     * anything, so an absent engine is a refusal rather than a composition
     * root that will not start — which `composition-roots.test.ts` proves.
     */
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
  ) {}

  async draft(request: EventAiDraftRequest): Promise<EventAiDraft> {
    if (this.ai === null || !(await this.ai.isEnabled())) throw unavailable();

    const [promptKey, timeoutMs, titleMax, descriptionMax] = await Promise.all([
      this.config.get('event.ai_draft_prompt_key'),
      this.config.get('event.ai_draft_timeout_ms'),
      this.config.get('event.title_max_length'),
      this.config.get('event.description_max_length'),
    ]);

    const context: AiCallContext = { userId: request.userId, audience: 'organizer' };
    const completion = await this.run(
      promptKey,
      {
        prompt: request.prompt,
        titleMaxLength: String(titleMax),
        descriptionMaxLength: String(descriptionMax),
      },
      context,
      timeoutMs,
    );
    if (completion === null) throw unavailable();

    const draft = parseEventDraft(completion, {
      title: titleMax,
      description: descriptionMax,
    });
    if (draft === null) {
      // The completion itself is never logged — ADR-034 §9. That an answer was
      // unusable is a fact about the prompt; what it said is the organizer's.
      this.logger.debug(`The event drafter answered "${promptKey}" unusably`);
      throw unavailable();
    }
    return draft;
  }

  /**
   * The bound, twice over.
   *
   * `options.timeoutMs` is what abandons the **provider** call, so a slow
   * vendor stops being billed for rather than merely stops being waited on.
   * The outer race is still here because it bounds the four gates above it —
   * a config read and two database reads — which the vendor timeout does not
   * reach. `run.catch(() => undefined)` before the race: a refusal arriving
   * after the bound has answered would otherwise be an unhandled rejection,
   * which is what took a worker down in P80's first draft.
   */
  private async run(
    promptKey: string,
    variables: Readonly<Record<string, string>>,
    context: AiCallContext,
    timeoutMs: number,
  ): Promise<string | null> {
    if (this.ai === null) return null;
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });

    const run = this.ai.run(promptKey, variables, context, { timeoutMs, consume: false });
    run.catch(() => undefined);

    try {
      return await Promise.race([run.then((answer) => answer.text).catch(() => null), bound]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}
