/**
 * Feature map §33's "business summaries, review highlights & insights, Popular
 * Offerings/dishes", and §9's result-card "AI snippet" (P84b · `AI-1`,
 * `BIZ-6`; ADR-097).
 *
 * ## One call, three readings
 *
 * The three are one prompt and one row. Three calls would cost three times as
 * much for grounding that overlaps almost completely, and — the reason that
 * actually decided it — three independent calls can **disagree**: a summary
 * saying a place is known for its tacos beside a Popular Offerings list of
 * pizzas is a page that reads as broken, and no amount of prompt care makes
 * two separate calls agree with each other.
 *
 * ## Nobody is waiting, so nothing is synchronous
 *
 * This runs in `api-worker`. That is the whole difference between this family
 * and P84a's: `AiRunOptions.timeoutMs` is still passed, but it is thirty
 * seconds rather than eight, because the bound exists to stop one listing
 * occupying a worker slot and not to answer a person. It is also why PRD §12
 * q112's "where does the result go and who is told" finally has an answer for
 * a queued call — into a column, and nobody.
 *
 * ## Both gates are asked twice
 *
 * `ai.enabled` and `ai_business_digest` decide whether a digest is **written**
 * and, separately, whether one already written is **rendered**. P83a's rule —
 * that turning a category off stops new content rather than hiding what people
 * already wrote — is about *people's* words and is right for them. A paragraph
 * a model wrote is exactly what an operator who turns AI off means to stop
 * seeing, and a kill switch that leaves generated prose on every business page
 * is not a kill switch.
 *
 * ## Nothing it names is invented
 *
 * `parseBusinessDigest` resolves every part against what was supplied: an
 * offering must name one of this listing's own products, a highlight must name
 * a review it was shown, and a summary must cite at least one source. The
 * stakes are higher here than anywhere in P84a — this text is on a public page
 * and on every result card, where an invented dish reads exactly like a real
 * one and is found out by ordering it.
 *
 * ## No feature key, and that is the seam this family needed
 *
 * The prompt row carries none. `can()` resolves plans against an account and
 * there is no account in a nightly job, so a key would not restrict the
 * feature — it would refuse every call at `plan` (q543). What bounds the spend
 * instead: the flag, `business.ai_digest_refresh.minIntervalHours`, the sweep's
 * own ceiling, and `ai_prompts.daily_limit`, which for an unattended caller is
 * one shared bucket.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  BUSINESS_HIGHLIGHT_COUNT,
  BUSINESS_OFFERING_COUNT,
  BUSINESS_SUMMARY_MAX,
  businessDigestAction,
  parseBusinessDigest,
  productTag,
  reviewTag,
  type AiCandidate,
  type BusinessDigest,
  type BusinessDigestCandidates,
  type DigestCandidateProduct,
} from '@jeiger/contracts';

import { AI_ENGINE, type AiCallContext, type AiEnginePort } from '../../ai/ai.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  REVIEW_AGGREGATE_LOOKUP,
  type ReviewAggregateLookup,
} from '../../content/reviews/review-aggregate.port.js';
import {
  REVIEW_EXCERPTS,
  type ReviewExcerptsPort,
} from '../../content/reviews/review-excerpts.port.js';
import { FlagsService } from '../../flags/flags.service.js';
import { ProductStore } from '../products/product.store.js';
import type { BusinessQaGrounding } from '../qa/business-qa.port.js';
import { BusinessQaSource } from '../qa/business-qa.source.js';
import { BusinessStore } from '../business.store.js';
import { BusinessDigestRow } from './business-digest.entity.js';
import { BusinessDigestStore } from './business-digest.store.js';
import type { BusinessDigestsPort } from './business-digest.port.js';

/** What one rebuild did, for the log and for the tests. */
export type DigestOutcome = 'written' | 'withdrawn' | 'kept' | 'unavailable';

/**
 * One review, as a tag the model may cite and the text it stands for.
 *
 * The pair travels together rather than as two parallel arrays, and that is
 * not tidiness: the tag's whole purpose is that `R3` in the answer resolves to
 * the review whose words were printed under `[R3]`, and two arrays that have
 * to stay in step is exactly how that stops being true.
 */
interface TaggedExcerpt {
  readonly candidate: AiCandidate<string>;
  readonly excerpt: string;
}

@Injectable()
export class BusinessDigestService implements BusinessDigestsPort {
  private readonly logger = new Logger(BusinessDigestService.name);

  constructor(
    private readonly store: BusinessDigestStore,
    private readonly businesses: BusinessStore,
    private readonly listings: BusinessQaSource,
    private readonly products: ProductStore,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    @Inject(REVIEW_AGGREGATE_LOOKUP) private readonly aggregates: ReviewAggregateLookup,
    /*
     * Optional for `QaRagService`'s reason: `BusinessModule` is in the indexer
     * too, which has no `AiModule`. An absent engine is "no digest", not a
     * composition root that will not start — and the *read* path does not use
     * it at all, so a search running in a process with no AI still serves
     * whatever digests are stored.
     */
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
    @Optional()
    @Inject(REVIEW_EXCERPTS)
    private readonly excerpts: ReviewExcerptsPort | null = null,
  ) {}

  /* ---------------------------------------------------------------- read */

  async digestsFor(businessIds: readonly string[]): Promise<ReadonlyMap<string, BusinessDigest>> {
    const empty = new Map<string, BusinessDigest>();
    if (businessIds.length === 0) return empty;

    try {
      if (!(await this.renderable())) return empty;
      const rows = await this.store.findMany(businessIds);
      return new Map([...rows].map(([id, row]) => [id, viewOf(row)]));
    } catch (error) {
      // A card without its snippet is a card. A search that 500s because a
      // decoration could not be read is not.
      this.logger.warn(`Could not read business digests: ${messageOf(error)}`);
      return empty;
    }
  }

  /** The listing page's own read. `null` for no digest and for AI switched off. */
  async digestFor(businessId: string): Promise<BusinessDigest | null> {
    const digests = await this.digestsFor([businessId]);
    return digests.get(businessId) ?? null;
  }

  /* ------------------------------------------------------------- rebuild */

  /**
   * Decide and act on one listing.
   *
   * The decision is `businessDigestAction`'s, a pure function over what is
   * stored and what the reviews say now — so "is it worth paying for a model
   * call" is property-tested rather than spread across this method.
   */
  async rebuild(businessId: string, now: Date): Promise<DigestOutcome> {
    const region = await this.regionOf(businessId);
    const scope = region === null ? {} : { region };

    /*
     * A listing nobody can see is **withdrawn**, not left alone. Two reasons:
     * a digest that survived an unpublishing would go live again the moment
     * the listing did, unreviewed and possibly months old; and a row that can
     * never be rebuilt would sit at the head of the sweep's "oldest first"
     * queue for ever, spending one of its nightly slots on nothing.
     */
    if (!(await this.published(businessId))) return this.withdraw(businessId, 'unpublished');

    if (!(await this.generatable(region))) return 'unavailable';

    const [rules, current, aggregate] = await Promise.all([
      this.config.get('business.ai_digest_refresh', scope),
      this.store.findOne(businessId),
      this.aggregates.aggregateFor('business', businessId),
    ]);

    const action = businessDigestAction(
      current === null
        ? null
        : { generatedAt: current.generatedAt, sourceReviewCount: current.sourceReviewCount },
      aggregate.reviewCount,
      rules,
      now,
    );

    if (action === 'keep') return 'kept';
    if (action === 'withdraw') {
      return this.withdraw(businessId, `${String(aggregate.reviewCount)} reviews`);
    }

    return this.generate(businessId, aggregate.reviewCount, region, now);
  }

  /**
   * The nightly pass: the oldest digests, re-decided.
   *
   * Bookkeeping, never correctness — it calls exactly the method the event
   * listener calls and decides nothing the listener would not. It exists
   * because the failure it catches is **silent and unreachable any other way**:
   * `review.created` fires only on a person's first review of an entity, so an
   * edit, a deletion and a moderator's removal enqueue nothing, and without
   * this a paragraph summarising twelve reviews would sit above two of them.
   */
  async sweep(now: Date, max: number): Promise<{ written: number; withdrawn: number }> {
    if (max <= 0) return { written: 0, withdrawn: 0 };

    const rows = await this.store.oldestDigests(max);
    let written = 0;
    let withdrawn = 0;

    for (const row of rows) {
      /*
       * Sequential on purpose, and the lint rule's suggestion is the wrong one
       * here: every iteration is a model call, so `Promise.all` would open
       * `business.ai_digest_sweep_max` vendor connections at once — the P59
       * failure, where a thousand rooms re-reading together refused a third of
       * their requests.
       */
      // oxlint-disable-next-line no-await-in-loop
      const outcome = await this.rebuild(row.businessId, now).catch((error: unknown) => {
        this.logger.warn(`business digest sweep skipped ${row.businessId}: ${messageOf(error)}`);
        return 'kept' as DigestOutcome;
      });
      if (outcome === 'written') written += 1;
      if (outcome === 'withdrawn') withdrawn += 1;
    }

    return { written, withdrawn };
  }

  /* ------------------------------------------------------------ internals */

  private async generate(
    businessId: string,
    reviewCount: number,
    region: string | null,
    now: Date,
  ): Promise<DigestOutcome> {
    const scope = region === null ? {} : { region };
    const [promptKey, timeoutMs, grounding] = await Promise.all([
      this.config.get('business.ai_digest_prompt_key', scope),
      this.config.get('business.ai_digest_timeout_ms', scope),
      this.config.get('business.ai_digest_grounding', scope),
    ]);

    const listing = await this.listings.grounding(businessId);
    if (listing === null) return 'unavailable';

    const [reviews, products] = await Promise.all([
      this.reviewCandidates(businessId, grounding.reviews, grounding.excerpt),
      this.productCandidates(businessId, grounding.products),
    ]);

    // Nothing to cite is nothing to ground on, and a model asked to cite from
    // an empty list invents a tag. Refuse before the call is paid for.
    if (reviews.length === 0) return 'unavailable';

    const candidates: BusinessDigestCandidates = {
      listing: true,
      reviews: reviews.map((review) => review.candidate),
      products,
    };
    // No account: this is a job. See the header for why the prompt row
    // therefore carries no feature key.
    const context: AiCallContext = region === null ? {} : { country: region };

    const answer = await this.run(
      promptKey,
      {
        businessName: listing.name,
        listing: renderListing(listing, grounding.excerpt),
        reviews: reviews
          .map((review) => `[${review.candidate.tag}] ${review.excerpt}`)
          .join('\n\n'),
        products:
          products.length === 0
            ? '(this business has no products listed)'
            : products.map((candidate) => `[${candidate.tag}] ${candidate.value.name}`).join('\n'),
        summaryMax: String(BUSINESS_SUMMARY_MAX),
        highlightMax: String(BUSINESS_HIGHLIGHT_COUNT),
        offeringMax: String(BUSINESS_OFFERING_COUNT),
      },
      context,
      timeoutMs,
    );
    if (answer === null) return 'unavailable';

    const digest = parseBusinessDigest(answer.text, candidates, now);
    if (digest === null) {
      // Never the completion — ADR-034 §9.
      this.logger.debug(`The digest model answered ${businessId} unusably`);
      return 'unavailable';
    }

    const row = new BusinessDigestRow();
    row.businessId = businessId;
    row.summary = digest.summary;
    row.highlights = [...digest.highlights];
    row.offerings = [...digest.offerings];
    row.promptKey = answer.promptKey;
    row.promptVersion = answer.promptVersion;
    row.model = answer.model;
    row.sourceReviewCount = reviewCount;
    row.generatedAt = now;
    await this.store.replace(row);

    this.logger.log(
      `business digest written for ${businessId} from ${String(reviewCount)} reviews ` +
        `(${String(digest.highlights.length)} highlights, ${String(digest.offerings.length)} offerings)`,
    );
    return 'written';
  }

  /**
   * Take a digest down, whatever the reason.
   *
   * Deleting rather than blanking: the row is derived and rebuildable, and a
   * digest with every part empty is one the CHECK constraint refuses anyway.
   * Answering `withdrawn` for a listing that had none is harmless and keeps
   * the caller from having to ask first.
   */
  private async withdraw(businessId: string, why: string): Promise<DigestOutcome> {
    await this.store.remove(businessId);
    this.logger.log(`business digest withdrawn for ${businessId} (${why})`);
    return 'withdrawn';
  }

  /** Whether this listing is one a visitor could be reading right now. */
  private async published(businessId: string): Promise<boolean> {
    const business = await this.businesses.findById(businessId);
    return business !== undefined && business.status === 'published';
  }

  /** The two gates on **writing**, asked again at the read by `renderable`. */
  private async generatable(region: string | null): Promise<boolean> {
    const on = await this.flags.isOn(
      'ai_business_digest',
      region === null ? {} : { country: region },
    );
    if (!on) return false;
    if (this.ai === null || this.excerpts === null) return false;
    return this.ai.isEnabled();
  }

  /** Both gates, for the read path. The flag is asked with no country: a page
   * renders the same text for every reader, so a digest cannot be on for one
   * visitor and off for another. */
  private async renderable(): Promise<boolean> {
    if (!(await this.flags.isOn('ai_business_digest', {}))) return false;
    // `AiService.isEnabled()` fails closed on an unreadable config store,
    // which is what a kill switch has to do. A process with no `AiModule`
    // reads the same row through `ConfigStore` instead.
    return this.config.get('ai.enabled');
  }

  private async regionOf(businessId: string): Promise<string | null> {
    const facts = await this.listings.facts([businessId]);
    return facts.get(businessId)?.country ?? null;
  }

  private async reviewCandidates(
    businessId: string,
    limit: number,
    excerpt: number,
  ): Promise<TaggedExcerpt[]> {
    if (this.excerpts === null || limit <= 0) return [];
    // Deliberately not caught: `REVIEW_EXCERPTS` throws on an unreadable store,
    // and a digest built from a hollow read would summarise nothing with the
    // confidence of a summary of everything. The job retries.
    const rows = await this.excerpts.excerptsFor('business', businessId, limit);
    return rows.map((row, index) => ({
      candidate: { tag: reviewTag(index), value: row.reviewId },
      excerpt: trim(row.text, excerpt),
    }));
  }

  private async productCandidates(
    businessId: string,
    limit: number,
  ): Promise<AiCandidate<DigestCandidateProduct>[]> {
    if (limit <= 0) return [];
    try {
      const { items } = await this.products.list({
        businessId,
        status: 'active',
        limit,
        offset: 0,
      });
      return items.map((item, index) => ({
        tag: productTag(index),
        value: { productId: item.id, name: item.name },
      }));
    } catch (error) {
      // Soft, unlike the reviews: a digest with no Popular Offerings is two
      // thirds of a digest, while a digest with no reviews is a fabrication.
      this.logger.warn(`Could not read digest product candidates: ${messageOf(error)}`);
      return [];
    }
  }

  /**
   * Run the prompt, bounded.
   *
   * `run.catch(() => undefined)` before the race, for the reason every caller
   * since P80 does it: a refusal arriving after the bound has answered would
   * otherwise be an unhandled rejection. `options.timeoutMs` is what actually
   * abandons the vendor call (P84a); the outer race only stops this job
   * waiting on it.
   *
   * No `consume` flag: there is no route, no guard and no receipt — and with
   * the prompt carrying no feature key there is nothing for `can()` to spend.
   */
  private async run(
    promptKey: string,
    variables: Readonly<Record<string, string>>,
    context: AiCallContext,
    timeoutMs: number,
  ): Promise<{ text: string; promptKey: string; promptVersion: number; model: string } | null> {
    if (this.ai === null) return null;
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });

    const call = this.ai.run(promptKey, variables, context, { timeoutMs });
    call.catch(() => undefined);

    try {
      return await Promise.race([
        call
          .then((result) => ({
            text: result.text,
            promptKey: result.promptKey,
            promptVersion: result.promptVersion,
            model: result.model,
          }))
          .catch(() => null),
        bound,
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

function viewOf(row: BusinessDigestRow): BusinessDigest {
  return {
    summary: row.summary,
    highlights: row.highlights,
    offerings: row.offerings,
    generatedAt: row.generatedAt.toISOString(),
  };
}

/**
 * The listing's own copy, **each line** bounded — `QaRagService`'s rule and
 * its reason: bounding the whole block would drop the hours, which is the fact
 * most of a summary's useful sentences are about, while one business with a
 * thousand-word history would push everything else out.
 */
function renderListing(listing: BusinessQaGrounding, excerpt: number): string {
  const lines: string[] = [];
  if (listing.description !== null) lines.push(listing.description);
  if (listing.specialties.length > 0) lines.push(`Specialties: ${listing.specialties.join(', ')}`);
  if (listing.highlights.length > 0) lines.push(`Highlights: ${listing.highlights.join(', ')}`);
  if (listing.history !== null) lines.push(listing.history);
  if (listing.priceLevel !== null) lines.push(`Price level: ${'$'.repeat(listing.priceLevel)}`);
  for (const attribute of listing.attributes) lines.push(`${attribute.label}: ${attribute.value}`);
  if (listing.hours.length > 0) lines.push(`Hours: ${listing.hours.join('; ')}`);
  return lines
    .map((line) => trim(line, excerpt))
    .join('\n')
    .trim();
}

function trim(text: string, max: number): string {
  const flat = text.replaceAll(/\s+/gu, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
