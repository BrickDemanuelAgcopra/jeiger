/* oxlint-disable no-underscore-dangle -- `_id` and `_source` are OpenSearch's
   own field names in an `mget` response. `search-index.service.ts` says the
   same thing for the same reason: this is a seam where an untyped HTTP
   response becomes a typed one, and it has to spell them. */
/* oxlint-disable no-await-in-loop -- the embedding loop is sequential on
   purpose: batches go to a vendor one at a time so a rebuild does not open a
   hundred concurrent paid requests from a job that has no deadline, and so a
   refusal that will not change stops the rest of the run rather than being
   asked five hundred more times. */
/**
 * `SRCH-2`'s vectors, attached on the way into the index (PDD §11: "embeddings
 * generated through the `ai` module provider abstraction"; ADR-092).
 *
 * ## Why it sits here rather than in the document sources
 *
 * A module that owns indexable rows registers a `SearchDocumentSource` and
 * builds the *words*. It must not learn that a model exists, which vendor
 * answers, how wide a vector is, or that any of that is switchable — the same
 * boundary that keeps `search.index_rules` out of `modules/business`. So the
 * embedding is added afterwards, to a document the source has already finished,
 * and five modules stay unaware that P83b happened.
 *
 * ## Three things make this cost money rather than time, and each has a rule
 *
 * **A document whose words have not changed is not re-embedded.** The vector's
 * fingerprint is written beside it (`embeddingHash`, `embeddingFingerprintOf`),
 * the batch reads back what is already indexed in one `mget`, and only the
 * misses are sent to the vendor. A full reindex of an unchanged corpus then
 * costs one `mget` per 500 documents and nothing at all in embeddings — which
 * is the difference between a rebuild being an operation and being a decision.
 * The fingerprint covers the **model and the dimension** too, so changing
 * either re-embeds everything: vectors from two models are not comparable, and
 * an index holding both produces plausible, wrong neighbours rather than an
 * error anybody would see.
 *
 * **An embedding failure never fails an index write.** A document is written
 * *without* a vector rather than not written at all. Search degrading from
 * hybrid to keyword while a vendor is down is an inconvenience; an indexer that
 * stops writing documents because a vendor is down is a directory that silently
 * stops updating. The unembedded document is still found by BM25, and the next
 * run — or the next change to the row — embeds it.
 *
 * **A refusal that cannot change within a run stops the run asking again.**
 * `disabled`, `no_provider`, `not_entitled` and `prompt_limit` are deployment
 * or budget state: they will answer the same way for the next ten thousand
 * documents, and asking is ten thousand round trips to be told no. A
 * `provider_error` is not in that set, because a 500 from a vendor is exactly
 * the thing that clears on its own.
 *
 * ## `search.vector` is a mapping, so this checks it and the mapping agrees
 *
 * A `dynamic: 'strict'` mapping **rejects the whole document** when it carries
 * a field the mapping does not have. So writing `embedding` to an index built
 * before the setting was turned on would not lose the vector — it would lose
 * the document, and with it the listing. That is why turning `search.vector` on
 * is an alias-swap rebuild (`RebuildService`) and not a toggle, and why this
 * reads the setting rather than assuming a deploy made it true.
 */

import { createHash } from 'node:crypto';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  embeddingFingerprintOf,
  embeddingTextOf,
  type SearchEntityType,
  type SearchVector,
} from '@jeiger/contracts';

import { AI_ENGINE, AiRefusedError, type AiEnginePort } from '../../ai/ai.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { OpenSearchService } from '../../../infra/opensearch/opensearch.service.js';
import { EMBED_BATCH_SIZE, PERMANENT_EMBED_REFUSALS } from '../search.constants.js';
import type { SearchDocument } from './search-document.types.js';

/** What one batch's embedding pass did, for the reindex log line. */
export interface EmbeddingOutcome {
  readonly embedded: number;
  readonly reused: number;
  readonly skipped: number;
}

const NOTHING: EmbeddingOutcome = { embedded: 0, reused: 0, skipped: 0 };

@Injectable()
export class DocumentEmbedder {
  private readonly logger = new Logger(DocumentEmbedder.name);

  /**
   * A refusal this process has already been given, so it stops asking.
   *
   * It is deliberately **not** per process forever: an operator who turns
   * `ai.enabled` back on mid-outage wants the next run to embed, and a run is
   * minutes while a pod is days. `begin()` is what clears it, and the two
   * things that walk a whole corpus — `ReindexService.reindex` and
   * `RebuildService.rebuild` — both call it before they start.
   *
   * A change-data-capture write does not, and that is the right trade: it
   * touches one document, so asking a vendor that has just said no costs a
   * round trip per event rather than per ten thousand.
   */
  private refusedFor: string | null = null;

  constructor(
    private readonly config: ConfigStore,
    private readonly opensearch: OpenSearchService,
    /*
     * `@Optional()`, and the composition it protects is the real one:
     * `api-core` has `SearchModule` without the indexer and `indexer.module.ts`
     * has both — but a test or a future deployable that builds the search
     * graph without `AiModule` must get "no vectors", not a container that
     * will not start. `QaRagService` records the same argument.
     */
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
  ) {}

  /**
   * Whether this process would write vectors at all.
   *
   * Private: the *query* side reads `search.vector` for itself
   * (`SearchService.resolveSemantic`), because what it needs to know is whether
   * to build a different query body rather than what the indexer would do.
   */
  private async settings(): Promise<SearchVector> {
    return this.config.get('search.vector');
  }

  /** Forget a refusal, so a new corpus walk asks the vendor again. */
  begin(): void {
    this.refusedFor = null;
  }

  /**
   * Attach a vector to each document that needs one.
   *
   * Returns the documents in the **same order** — a caller pairs them with the
   * ids it is writing, and a reordering here would index every document under
   * its neighbour's id.
   *
   * @param target The concrete index or alias the hashes are read back from.
   * During a rebuild that is the index being built, which is empty — so nothing
   * is reused and everything is embedded, which is the correct answer for an
   * index that has never held a vector.
   */
  async attach(
    index: SearchEntityType,
    documents: readonly SearchDocument[],
    target?: string,
  ): Promise<{ documents: readonly SearchDocument[]; outcome: EmbeddingOutcome }> {
    if (documents.length === 0) return { documents, outcome: NOTHING };

    const vector = await this.settings();
    if (!vector.enabled || vector.dimension === null || this.ai === null) {
      return { documents, outcome: NOTHING };
    }

    const model = await this.modelName();
    const texts = documents.map((document) => embeddingTextOf(document));
    const wanted = texts.map((text) =>
      text.length === 0
        ? null
        : embeddingFingerprintOf(text, model, vector.dimension as number, sha256),
    );

    const known = await this.knownVectors(
      target ?? this.opensearch.nameOf(index),
      documents.map((document) => document.id),
    );

    /* What is already right, and what has to be bought. */
    const reuse = new Map<number, readonly number[]>();
    const toEmbed: { position: number; text: string }[] = [];

    wanted.forEach((fingerprint, position) => {
      if (fingerprint === null) return;
      const id = documents[position]?.id;
      const existing = id === undefined ? undefined : known.get(id);
      if (existing !== undefined && existing.hash === fingerprint) {
        reuse.set(position, existing.embedding);
        return;
      }
      toEmbed.push({ position, text: texts[position] as string });
    });

    const fresh = await this.embed(toEmbed, vector.dimension);

    let embedded = 0;
    let skipped = 0;
    const out = documents.map((document, position) => {
      const fingerprint = wanted[position];
      if (fingerprint === null || fingerprint === undefined) {
        // Nothing to say about it — a document with no words is not embedded,
        // and writing a zero vector would make it a neighbour of everything.
        return document;
      }

      const reused = reuse.get(position);
      if (reused !== undefined)
        return { ...document, embedding: reused, embeddingHash: fingerprint };

      const vectorForDocument = fresh.get(position);
      if (vectorForDocument === undefined) {
        skipped += 1;
        return document;
      }

      embedded += 1;
      return { ...document, embedding: vectorForDocument, embeddingHash: fingerprint };
    });

    return { documents: out, outcome: { embedded, reused: reuse.size, skipped } };
  }

  /* ---------------------------------------------------------------- private */

  /**
   * The vendor call, in batches, with one failure policy.
   *
   * Batched because an embedding endpoint takes many inputs per request and a
   * request per document would be five hundred round trips for one page of a
   * rebuild. Sequential because the point of an indexer is to be unhurried —
   * the argument `ReindexService` makes about its own walk.
   */
  private async embed(
    requests: readonly { position: number; text: string }[],
    dimension: number,
  ): Promise<Map<number, readonly number[]>> {
    const vectors = new Map<number, readonly number[]>();
    if (requests.length === 0 || this.ai === null) return vectors;

    for (let start = 0; start < requests.length; start += EMBED_BATCH_SIZE) {
      if (this.refusedFor !== null) break;
      const batch = requests.slice(start, start + EMBED_BATCH_SIZE);

      try {
        const answer = await this.ai.embed(
          batch.map((entry) => entry.text),
          // `null`: §29 sells no tier of semantic search, and the indexer has
          // no account to resolve a plan against. `AiGateKey` argues it out.
          null,
          {},
          dimension,
        );

        answer.vectors.forEach((embedding, offset) => {
          const entry = batch[offset];
          // A vendor that answered with fewer vectors than inputs has answered
          // about documents we cannot identify; the extras are left unembedded
          // rather than paired by position with the wrong text.
          if (entry !== undefined && embedding.length === dimension) {
            vectors.set(entry.position, embedding);
          }
        });
      } catch (error) {
        this.noteFailure(error);
      }
    }

    return vectors;
  }

  /**
   * Record a failure, and decide whether to stop asking.
   *
   * Never rethrows: the caller is an index write, and a document without a
   * vector is a document that is still findable.
   */
  private noteFailure(error: unknown): void {
    const reason = error instanceof AiRefusedError ? error.reason : 'provider_error';

    if ((PERMANENT_EMBED_REFUSALS as readonly string[]).includes(reason)) {
      this.refusedFor = reason;
      this.logger.warn(
        `embeddings are unavailable (${reason}); documents will be indexed without vectors until the next run`,
      );
      return;
    }

    this.logger.warn(`an embedding batch failed (${reason}); those documents carry no vector`);
  }

  /** The embedding model this deployment resolves, for the fingerprint. */
  private async modelName(): Promise<string> {
    try {
      const models = await this.config.get('ai.models');
      const named = (models as Record<string, unknown>)['embed'];
      return typeof named === 'string' && named.length > 0 ? named : 'default';
    } catch {
      /*
       * `ai.models` has no catalogued default, so an unconfigured deployment
       * throws here. `'default'` keeps the fingerprint *stable* rather than
       * accurate: with no model configured there is no provider either, so
       * nothing is embedded and nothing compares the value.
       */
      return 'default';
    }
  }

  /**
   * The vectors already in the index for these ids, by id.
   *
   * One `mget` rather than a search: the ids are known exactly, and `mget`
   * skips scoring entirely. A failure answers "nothing is known", which costs
   * an embedding pass and never costs correctness — the safe direction, since
   * the opposite would reuse a vector that may not be there.
   */
  private async knownVectors(
    target: string,
    ids: readonly string[],
  ): Promise<Map<string, { hash: string; embedding: readonly number[] }>> {
    const known = new Map<string, { hash: string; embedding: readonly number[] }>();
    if (ids.length === 0) return known;

    try {
      const response = await this.opensearch.client.mget({
        index: target,
        body: { ids: [...ids] },
        _source: ['embedding', 'embeddingHash'],
      });

      const docs = (response.body as { docs?: readonly RawDoc[] }).docs ?? [];
      for (const doc of docs) {
        const source = doc._source;
        if (doc.found !== true || source === undefined) continue;
        const { embedding, embeddingHash } = source;
        if (typeof embeddingHash !== 'string' || !Array.isArray(embedding)) continue;
        known.set(String(doc._id), { hash: embeddingHash, embedding: embedding as number[] });
      }
    } catch (error) {
      this.logger.debug(
        `could not read existing vectors from ${target}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    return known;
  }
}

/** The parts of an `mget` response this reads. */
interface RawDoc {
  readonly _id?: unknown;
  readonly found?: boolean;
  readonly _source?: { embedding?: unknown; embeddingHash?: unknown };
}

/** The digest `embeddingFingerprintOf` takes; see its header for why it is a parameter. */
function sha256(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}
