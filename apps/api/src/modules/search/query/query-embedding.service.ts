/**
 * The vector for a phrase somebody typed (`SRCH-2`; ADR-092).
 *
 * The indexer's embeddings are bought once per document and never on a hot
 * path. This one is bought **inside a search**, which makes it a different
 * problem with three rules:
 *
 * **It is cached, keyed by the phrase.** `normaliseSearchText` is the same
 * spelling of "the same query" the analytics aggregate and the editorial slots
 * already use, so "Coffee Near Me" and "coffee near me" share one vector. A day
 * of Redis is what turns semantic search from a vendor call per searcher into a
 * vendor call per *phrase*, and the popular phrases are exactly the ones a
 * directory sees most.
 *
 * **The wait is bounded here, and a failure is not an error.** Nothing here
 * throws: an absent vector means the search runs `buildSearchBody` and ranks by
 * BM25, which is what it did before P83b. A semantic search that degrades to a
 * keyword search is a slightly worse result list; a search that 500s because a
 * vendor was slow is a broken directory.
 *
 * The bound is **this service's own race** (`EMBED_RACE_MS`), and it has to be:
 * unlike `AiEnginePort.transcribe`, `embed` takes no caller timeout at all — it
 * uses `ai.timeout_ms`, which defaults to sixty seconds because it was written
 * for a batch job. Nothing below this line would stop an API replica holding a
 * search open for a minute.
 *
 * **A short phrase is never embedded.** `search.hybrid.minQueryLength` exists
 * because a client sends a request per keystroke and a two-character query has
 * no semantics to find — embedding it buys noise at full price.
 *
 * ## The TTL is load-bearing, not a tuning knob
 *
 * A hybrid cursor names the mode it was minted in, and a page that cannot
 * reproduce its embedding ends the scroll rather than silently resuming a
 * different ordering (`SearchService`). A cache lifetime shorter than a reading
 * session would turn that safety rule into a visible bug, which is why
 * `QUERY_EMBEDDING_TTL_SECONDS` is a day and why it is a constant with an
 * argument rather than a row somebody might set to five minutes.
 */

import { createHash } from 'node:crypto';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import { normaliseSearchText, type SearchHybrid, type SearchVector } from '@jeiger/contracts';

import { AI_ENGINE, type AiEnginePort } from '../../ai/ai.port.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { QUERY_EMBEDDING_TTL_SECONDS, SEARCH_CACHE_PREFIXES } from '../search.constants.js';

@Injectable()
export class QueryEmbeddingService {
  private readonly logger = new Logger(QueryEmbeddingService.name);

  constructor(
    @InjectRedis('cache') private readonly cache: RedisKeyValue,
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
  ) {}

  /**
   * The vector for one phrase, or `null` for every reason there is not one.
   *
   * One value for "too short", "AI is off", "no provider", "the vendor was
   * slow" and "the vendor errored", because there is nothing a search could do
   * differently about any of them — it runs the keyword query. The `QA-1` rule
   * that every way of not having an answer collapses to the one a caller can
   * act on.
   */
  async vectorFor(
    text: string,
    hybrid: SearchHybrid,
    vector: SearchVector,
  ): Promise<readonly number[] | null> {
    const phrase = normaliseSearchText(text);
    if (phrase.length < hybrid.minQueryLength) return null;
    if (!vector.enabled || vector.dimension === null) return null;

    const key = this.keyFor(phrase, vector.dimension);
    const cached = await this.readCached(key, vector.dimension);
    if (cached !== null) return cached;

    if (this.ai === null) return null;

    const embedded = await this.embed(phrase, vector.dimension);
    if (embedded === null) return null;

    await this.writeCached(key, embedded);
    return embedded;
  }

  /* ---------------------------------------------------------------- private */

  /**
   * The vendor call, raced against the caller's bound.
   *
   * `.catch(() => null)` on the promise itself rather than only in the `try`,
   * because the race leaves the slower promise running: an engine that refuses
   * two seconds after this returned would otherwise be an unhandled rejection
   * taking the process down. The `QaRagService` idiom.
   */
  private async embed(phrase: string, dimension: number): Promise<readonly number[] | null> {
    const call = this.ai
      ?.embed([phrase], null, {}, dimension)
      .then((answer) => answer.vectors[0] ?? null)
      .catch((error: unknown) => {
        this.logger.debug(
          `no vector for a query: ${error instanceof Error ? error.message : String(error)}`,
        );
        return null;
      });

    const raced = await Promise.race([
      call,
      new Promise<null>((resolve) => {
        const timer = setTimeout(() => {
          resolve(null);
        }, EMBED_RACE_MS);
        // The API replica must be able to shut down while a vendor is hanging.
        timer.unref?.();
      }),
    ]);

    // A vendor answering the wrong width is answering about a different model,
    // and a vector of the wrong length is a 400 from the cluster rather than a
    // worse result — so it is treated as no answer.
    return raced != null && raced.length === dimension ? raced : null;
  }

  /**
   * The cache key.
   *
   * Hashed rather than the phrase itself, for two reasons that both matter: a
   * Redis key listing is a list of what people searched for, and a phrase can
   * contain anything including a newline, a colon and 400 characters. The
   * dimension is in the key so a `search.vector` change cannot serve a vector
   * of the wrong width from before it.
   */
  private keyFor(phrase: string, dimension: number): string {
    const digest = createHash('sha256')
      .update(`${String(dimension)}\u0000${phrase}`, 'utf8')
      .digest('base64url');
    return `${SEARCH_CACHE_PREFIXES.queryEmbedding}${digest}`;
  }

  private async readCached(key: string, dimension: number): Promise<readonly number[] | null> {
    try {
      const raw = await this.cache.get(key);
      if (raw === null) return null;
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed) || parsed.length !== dimension) return null;
      return parsed.every((entry) => typeof entry === 'number') ? (parsed as number[]) : null;
    } catch {
      // An unreachable cache costs an embedding, never a search.
      return null;
    }
  }

  private async writeCached(key: string, embedding: readonly number[]): Promise<void> {
    try {
      await this.cache.set(key, JSON.stringify(embedding), 'EX', QUERY_EMBEDDING_TTL_SECONDS);
    } catch {
      /* The vector is in hand; failing to keep it is not a failure. */
    }
  }
}

/**
 * How long a search will wait for an embedding before ranking without one.
 *
 * A resource bound rather than a product rule — the argument the throttle
 * buckets make — and a *hard* one: it sits below every configurable AI timeout
 * on purpose, so a deployment that raised `ai.timeout_ms` for a batch job does
 * not thereby make every search hold an API replica open. Eight hundred
 * milliseconds is several times a healthy embedding call and far under what a
 * reader would notice as a broken page.
 */
const EMBED_RACE_MS = 800;
