/**
 * The AI answer above a business's Q&A (P83a · `QA-1`; feature map §20 row 2,
 * "AI business Q&A (RAG over business data & reviews)"; ADR-091).
 *
 * ## Retrieval is three sources and a tag each
 *
 * The listing's own words (`L1`), the answers people have already given about
 * this listing (`A1`…), and its reviews (`R1`…) — the two §20 names, plus the
 * one it implies, because a question somebody has already answered should be
 * answered the same way twice. Every source is text a visitor can already
 * read: nothing private is assembled and nothing about a *person* is, which is
 * why the grounding carries no author names.
 *
 * There is no vector search here. `SRCH-2`'s embeddings and the `knn_vector`
 * field are TASK-083b's, and a business's own page is small enough that
 * "everything it says, most-helpful first" is the whole corpus — retrieval
 * over a few dozen paragraphs is a `LIMIT`, not an index.
 *
 * ## An answer that cites nothing is not an answer
 *
 * `parseRagAnswer` refuses a completion whose citations name no supplied tag,
 * and this returns `available: false` for it. A model asked to ground itself
 * will occasionally cite a plausible tag it invented, and an answer grounded
 * in an invented source reads exactly like a real one — which is the failure
 * "with citations" exists to prevent. It is also the acceptance criterion.
 *
 * ## The caller idiom
 *
 * `isEnabled()` → the prompt key and the bound → `run()` raced against the
 * bound, with `run.catch(() => undefined)` so a late refusal is not an
 * unhandled rejection → parse strictly → one deterministic outcome. The
 * `WaitEstimatorService` / `ServiceSuggestionService` shape, including the
 * reason for the short bound: `ai.timeout_ms` is sixty seconds and this is a
 * synchronous HTTP handler.
 *
 * Every failure — switched off, no registered prompt, refused, too slow, prose
 * instead of JSON, an answer citing nothing — collapses to the same
 * `available: false`. There is nothing a reader could do about any of them,
 * and six ways of saying "no AI answer" is six things a client has to render.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  parseRagAnswer,
  type QaAiAnswer,
  type QaCitation,
  type QaGroundingSource,
} from '@jeiger/contracts';

import { AI_ENGINE, type AiCallContext, type AiEnginePort } from '../../ai/ai.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  BUSINESS_QA,
  type BusinessQaGrounding,
  type BusinessQaPort,
} from '../../business/qa/business-qa.port.js';
import { ReviewStore } from '../reviews/review.store.js';
import { QaStore } from './qa.store.js';
import { QaService } from './qa.service.js';

/** What every refusal answers with. */
const UNAVAILABLE: QaAiAnswer = { available: false, answer: null, citations: [] };

@Injectable()
export class QaRagService {
  private readonly logger = new Logger(QaRagService.name);

  constructor(
    private readonly qa: QaService,
    private readonly store: QaStore,
    private readonly reviews: ReviewStore,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    /*
     * Optional, and for the reason `PortfolioAiService`'s is: `ContentModule`
     * is also in `indexer.module.ts`, which has no `AiModule`. The indexer
     * never answers a question, so an absent engine is "no AI answer" rather
     * than a composition root that will not start — which
     * `composition-roots.test.ts` is what proves.
     */
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null,
    @Inject(BUSINESS_QA) private readonly businesses: BusinessQaPort,
  ) {}

  async answer(
    businessId: string,
    question: string,
    principal: Principal,
  ): Promise<QaAiAnswer> {
    // The listing has to be one this person may see and ask about at all; the
    // refusals that throws are the route's, not "no AI answer".
    const subject = await this.qa.subjectFor(businessId, principal, { requireCategory: true });

    const on = await this.flags.isOn('ai_business_qa', {
      userId: principal.id,
      ...(subject.facts.country === null ? {} : { country: subject.facts.country }),
    });
    if (!on) return UNAVAILABLE;

    if (this.ai === null || !(await this.ai.isEnabled())) return UNAVAILABLE;

    const [promptKey, timeoutMs, groundingRules] = await Promise.all([
      this.config.get('qa.rag_prompt_key', subject.context),
      this.config.get('qa.rag_timeout_ms', subject.context),
      this.config.get('qa.rag_grounding', subject.context),
    ]);

    const sources = await this.gather(businessId, groundingRules);
    // Nothing to cite means nothing can be grounded, and a model asked to cite
    // from an empty list will invent a tag. Refuse before spending the call.
    if (sources.length === 0) return UNAVAILABLE;

    const context: AiCallContext = {
      userId: principal.id,
      audience: 'consumer',
      ...(subject.facts.country === null ? {} : { country: subject.facts.country }),
      categoryIds: subject.facts.categoryIds,
    };

    const completion = await this.run(
      promptKey,
      {
        question,
        businessName: subject.facts.name,
        sources: renderSources(sources),
      },
      context,
      timeoutMs,
    );
    if (completion === null) return UNAVAILABLE;

    const parsed = parseRagAnswer(completion, sources);
    if (parsed === null) {
      this.logger.debug(`The Q&A model answered ${businessId} without a usable citation`);
      return UNAVAILABLE;
    }
    return { available: true, answer: parsed.answer, citations: [...parsed.citations] };
  }

  /**
   * Run the prompt, bounded by `qa.rag_timeout_ms`.
   *
   * `run.catch(() => undefined)` before the race: an `AiRefusedError` that
   * arrives after the bound has already answered would otherwise be an
   * unhandled rejection, which is what took a worker down in P80's first
   * draft. Nothing here logs the completion or the question — a model's
   * refusal reason is a fact about the platform and the text is the person's.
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

    const run = this.ai.run(promptKey, variables, context);
    run.catch(() => undefined);

    try {
      const result = await Promise.race([
        run.then((answer) => answer.text).catch(() => null),
        bound,
      ]);
      return result;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /**
   * The listing, then its existing answers, then its reviews — each excerpted.
   *
   * Tagged `L1`, `A1`…, `R1`… rather than by id: an id is a 36-character
   * string a model has to reproduce exactly to be understood, and one mistyped
   * character makes an answer uncitable. A short tag it can copy.
   *
   * A source that cannot be read is left out rather than failing the answer:
   * an answer grounded in two of three sources is still grounded.
   */
  private async gather(
    businessId: string,
    rules: { reviews: number; answers: number; excerpt: number },
  ): Promise<QaGroundingSource[]> {
    const sources: QaGroundingSource[] = [];

    const listing = await this.businesses.grounding(businessId).catch(() => null);
    if (listing !== null) {
      const text = renderListing(listing, rules.excerpt);
      if (text.length > 0) {
        sources.push({ tag: 'L1', citation: citation('listing', null, text) });
      }
    }

    if (rules.answers > 0) {
      const answers = await this.answersFor(businessId, rules.answers);
      for (const [index, answer] of answers.entries()) {
        sources.push({
          tag: `A${index + 1}`,
          citation: citation('answer', answer.id, trim(answer.body ?? '', rules.excerpt)),
        });
      }
    }

    if (rules.reviews > 0) {
      const reviews = await this.reviewsFor(businessId, rules.reviews);
      for (const [index, review] of reviews.entries()) {
        sources.push({
          tag: `R${index + 1}`,
          citation: citation('review', review.id, trim(review.text ?? '', rules.excerpt)),
        });
      }
    }

    return sources.filter((source) => source.citation.excerpt.length > 0);
  }

  private async answersFor(
    businessId: string,
    limit: number,
  ): Promise<{ id: string; body: string | null }[]> {
    try {
      const rows = await this.store.listAnswersForBusiness(businessId, limit);
      return rows.map((row) => ({ id: row.id, body: row.body }));
    } catch (error) {
      this.logger.warn(`Could not read Q&A grounding answers: ${message(error)}`);
      return [];
    }
  }

  private async reviewsFor(
    businessId: string,
    limit: number,
  ): Promise<{ id: string; text: string | null }[]> {
    try {
      const rows = await this.reviews.list({
        entityType: 'business',
        entityId: businessId,
        sort: 'default',
        hasText: true,
        limit,
        offset: 0,
      });
      return rows.map((row) => ({ id: row.id, text: row.text }));
    } catch (error) {
      this.logger.warn(`Could not read Q&A grounding reviews: ${message(error)}`);
      return [];
    }
  }
}

function citation(kind: QaCitation['kind'], id: string | null, excerpt: string): QaCitation {
  return { kind, id, excerpt };
}

/**
 * The listing's own copy as one block of prose, **each line** bounded by
 * `qa.rag_grounding.excerpt`.
 *
 * Per line rather than per block, and that is not a detail: the block ends
 * with the opening hours, and "are you open on Sunday?" is one of the two
 * questions a Q&A section exists for. Truncating the whole block would drop
 * exactly the fact most questions need, while a business with a thousand-word
 * history would push everything else out. Bounding each line keeps the long
 * prose fields in check and leaves the short structured ones whole.
 */
function renderListing(listing: BusinessQaGrounding, excerpt: number): string {
  const lines: string[] = [];
  if (listing.description !== null) lines.push(listing.description);
  if (listing.specialties.length > 0) lines.push(`Specialties: ${listing.specialties.join(', ')}`);
  if (listing.highlights.length > 0) lines.push(`Highlights: ${listing.highlights.join(', ')}`);
  if (listing.history !== null) lines.push(listing.history);
  if (listing.address !== null) lines.push(`Address: ${listing.address}`);
  if (listing.priceLevel !== null) lines.push(`Price level: ${'$'.repeat(listing.priceLevel)}`);
  for (const attribute of listing.attributes) lines.push(`${attribute.label}: ${attribute.value}`);
  if (listing.hours.length > 0) lines.push(`Hours: ${listing.hours.join('; ')}`);
  return lines
    .map((line) => trim(line, excerpt))
    .join('\n')
    .trim();
}

/**
 * The block the prompt's `{{sources}}` variable carries.
 *
 * One tagged paragraph per source, because a model given a JSON array of
 * objects spends its attention on the shape. The tag is what it is asked to
 * cite, so it leads the line.
 */
function renderSources(sources: readonly QaGroundingSource[]): string {
  return sources
    .map((source) => `[${source.tag}] (${source.citation.kind}) ${source.citation.excerpt}`)
    .join('\n\n');
}

function trim(text: string, max: number): string {
  const flat = text.replaceAll(/\s+/gu, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
