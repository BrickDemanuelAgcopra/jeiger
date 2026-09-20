/**
 * `DocumentEmbedder` and the alias-swap rebuild (`SRCH-2`; P83b · TASK-083b).
 *
 * Every test here is aimed at a failure that would be *silent* in production:
 *
 *  - **re-embedding what has not changed** costs money and nothing reports it,
 *    so the fingerprint reuse is asserted both ways — a reused vector *and* a
 *    text change that correctly buys a new one;
 *  - **an embedding failure taking the index down** would turn a vendor outage
 *    into a directory that stops updating, so the document must be written
 *    without a vector rather than not written;
 *  - **asking a vendor ten thousand times for the same refusal** is what a run
 *    does if it does not notice that `disabled` will not change;
 *  - **a reordered batch** would index every document under its neighbour's id,
 *    which is the worst thing in this file and the easiest to introduce.
 *
 * The rebuild's own rules — dual writing, the atomic alias move, the settle —
 * need a real cluster and are in `search-semantic.integration.test.ts`. What is
 * here is what it does with what it is given.
 */

import { describe, expect, it, vi } from 'vitest';
import { embeddingFingerprintOf, embeddingTextOf } from '@jeiger/contracts';
import { createHash } from 'node:crypto';

import { DocumentEmbedder } from '../../../src/modules/search/index/document-embedder.service.js';
import { AiRefusedError } from '../../../src/modules/ai/ai.port.js';
import { RebuildService } from '../../../src/modules/search/reindex/rebuild.service.js';
import { SearchDocumentRegistry } from '../../../src/modules/search/index/document-source.registry.js';
import {
  BUILD_TARGET_CACHE_MS,
  REBUILD_DUAL_WRITE_SETTLE_MS,
} from '../../../src/modules/search/search.constants.js';
import {
  FakeDocumentSource,
  FakeSearchConfig,
  FakeSearchIndex,
  searchDocument,
  BUSINESS,
  OTHER_BUSINESS,
} from './support/fakes.js';

const DIMENSION = 4;
const sha256 = (input: string) => createHash('sha256').update(input, 'utf8').digest('hex');

/** A fake `mget`, so the embedder can be told what the index already holds. */
function opensearchWith(docs: Record<string, { embedding: number[]; embeddingHash: string }>) {
  return {
    nameOf: (index: string) => `test_${index}_index`,
    client: {
      mget: vi.fn(async ({ body }: { body: { ids: string[] } }) => ({
        body: {
          docs: body.ids.map((id) => {
            const found = docs[id];
            return found === undefined
              ? { _id: id, found: false }
              : { _id: id, found: true, _source: found };
          }),
        },
      })),
    },
  };
}

function embedder(
  opensearch: ReturnType<typeof opensearchWith>,
  ai: { embed: ReturnType<typeof vi.fn> } | null,
  over: Record<string, unknown> = {},
): DocumentEmbedder {
  const config = new FakeSearchConfig();
  config.set('search.vector', { enabled: true, dimension: DIMENSION });
  config.set('ai.models', { embed: 'test-embed-1' } as never);
  for (const [key, value] of Object.entries(over)) config.set(key as never, value as never);
  return new DocumentEmbedder(config as never, opensearch as never, ai as never);
}

const vectorFor = (seed: number) => Array.from({ length: DIMENSION }, (_entry, i) => seed + i / 10);

/** A vendor that answers one vector per input. */
const goodAi = () => ({
  embed: vi.fn(async (inputs: readonly string[]) => ({
    vectors: inputs.map((_text, position) => vectorFor(position + 1)),
    model: 'test-embed-1',
    provider: 'openai' as const,
    usage: { inputTokens: 1, outputTokens: 0 },
    costMicros: 0,
    currency: 'USD' as const,
  })),
});

describe('DocumentEmbedder', () => {
  it('embeds a document and stamps the fingerprint of the text it embedded', async () => {
    const ai = goodAi();
    const document = searchDocument({ name: 'Blue Bottle', description: 'Coffee.' });

    const { documents, outcome } = await embedder(opensearchWith({}), ai).attach('business', [
      document,
    ]);

    expect(ai.embed).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ embedded: 1, reused: 0, skipped: 0 });
    expect(documents[0]?.embedding).toEqual(vectorFor(1));
    expect(documents[0]?.embeddingHash).toBe(
      embeddingFingerprintOf(embeddingTextOf(document), 'test-embed-1', DIMENSION, sha256),
    );
  });

  it('reuses the vector already indexed when the words have not changed', async () => {
    const ai = goodAi();
    const document = searchDocument({ name: 'Blue Bottle', description: 'Coffee.' });
    const hash = embeddingFingerprintOf(
      embeddingTextOf(document),
      'test-embed-1',
      DIMENSION,
      sha256,
    );

    const { documents, outcome } = await embedder(
      opensearchWith({ [document.id]: { embedding: vectorFor(9), embeddingHash: hash } }),
      ai,
    ).attach('business', [document]);

    // Nothing was bought, and the document still carries a vector.
    expect(ai.embed).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ embedded: 0, reused: 1 });
    expect(documents[0]?.embedding).toEqual(vectorFor(9));
  });

  it('buys a new one when a word changed, and when the model changed', async () => {
    const stale = searchDocument({ name: 'Blue Bottle', description: 'Coffee.' });
    const hash = embeddingFingerprintOf(embeddingTextOf(stale), 'test-embed-1', DIMENSION, sha256);
    const index = opensearchWith({ [stale.id]: { embedding: vectorFor(9), embeddingHash: hash } });

    const changed = goodAi();
    await embedder(index, changed).attach('business', [
      searchDocument({ name: 'Blue Bottle', description: 'Tea now.' }),
    ]);
    expect(changed.embed).toHaveBeenCalledTimes(1);

    // The same text, a different model: vectors from two models are not
    // comparable, and an index holding both gives plausible wrong neighbours.
    const remodelled = goodAi();
    await embedder(index, remodelled, { 'ai.models': { embed: 'test-embed-2' } }).attach(
      'business',
      [stale],
    );
    expect(remodelled.embed).toHaveBeenCalledTimes(1);
  });

  it('keeps the documents in the order it was given them', async () => {
    const ai = goodAi();
    const first = searchDocument({ id: BUSINESS, name: 'Alpha' });
    const second = searchDocument({ id: OTHER_BUSINESS, name: 'Beta' });

    const { documents } = await embedder(opensearchWith({}), ai).attach('business', [
      first,
      second,
    ]);

    // A reordering here would index every document under its neighbour's id.
    expect(documents.map((document) => document.id)).toEqual([BUSINESS, OTHER_BUSINESS]);
    expect(documents[0]?.embedding).toEqual(vectorFor(1));
    expect(documents[1]?.embedding).toEqual(vectorFor(2));
  });

  it('indexes the document without a vector when the vendor fails', async () => {
    const ai = {
      embed: vi.fn(async () => {
        throw new AiRefusedError('provider_error', 'boom');
      }),
    };

    const { documents, outcome } = await embedder(opensearchWith({}), ai).attach('business', [
      searchDocument(),
    ]);

    // Search degrading from hybrid to keyword beats an indexer that stops.
    expect(documents[0]).not.toHaveProperty('embedding');
    expect(outcome).toMatchObject({ embedded: 0, skipped: 1 });
  });

  it('stops asking after a refusal that will not change within the run', async () => {
    const ai = {
      embed: vi.fn(async () => {
        throw new AiRefusedError('disabled', 'AI is off');
      }),
    };
    const service = embedder(opensearchWith({}), ai);
    service.begin();

    // Two hundred documents, `EMBED_BATCH_SIZE` is a hundred: two batches if it
    // keeps asking, one if it notices.
    const documents = Array.from({ length: 200 }, (_entry, position) =>
      searchDocument({ id: `doc-${String(position)}`, name: `Listing ${String(position)}` }),
    );
    await service.attach('business', documents);

    expect(ai.embed).toHaveBeenCalledTimes(1);
  });

  it('keeps asking after a failure that clears on its own', async () => {
    const ai = {
      embed: vi.fn(async () => {
        throw new AiRefusedError('provider_error', 'a bad minute');
      }),
    };
    const service = embedder(opensearchWith({}), ai);
    service.begin();

    await service.attach(
      'business',
      Array.from({ length: 200 }, (_entry, position) =>
        searchDocument({ id: `doc-${String(position)}`, name: `Listing ${String(position)}` }),
      ),
    );

    // A 500 from a vendor is exactly the failure that clears, so treating it as
    // permanent would leave a whole rebuild unembedded over one bad minute.
    expect(ai.embed).toHaveBeenCalledTimes(2);
  });

  it('embeds nothing at all when the setting is off, or when no engine is wired', async () => {
    const ai = goodAi();
    const off = await embedder(opensearchWith({}), ai, {
      'search.vector': { enabled: false, dimension: null },
    }).attach('business', [searchDocument()]);
    expect(ai.embed).not.toHaveBeenCalled();
    expect(off.documents[0]).not.toHaveProperty('embedding');

    const unwired = await embedder(opensearchWith({}), null).attach('business', [searchDocument()]);
    expect(unwired.documents[0]).not.toHaveProperty('embedding');
  });

  it('does not embed a document with no words, rather than making it a neighbour of everything', async () => {
    const ai = goodAi();
    const blank = searchDocument({ name: '', description: null, keywords: [], tags: [] });

    const { documents } = await embedder(opensearchWith({}), ai).attach('business', [blank]);

    expect(ai.embed).not.toHaveBeenCalled();
    expect(documents[0]).not.toHaveProperty('embedding');
  });

  it('treats a vector of the wrong width as no answer', async () => {
    const ai = {
      embed: vi.fn(async () => ({
        vectors: [[0.1, 0.2]],
        model: 'test-embed-1',
        provider: 'openai' as const,
        usage: { inputTokens: 1, outputTokens: 0 },
        costMicros: 0,
        currency: 'USD' as const,
      })),
    };

    const { documents } = await embedder(opensearchWith({}), ai).attach('business', [
      searchDocument(),
    ]);

    // Two numbers where the mapping declares four is a 400 from the cluster on
    // the write, which would take the whole document with it.
    expect(documents[0]).not.toHaveProperty('embedding');
  });

  it('embeds everything when the index cannot be read, which costs money and never correctness', async () => {
    const ai = goodAi();
    const broken = {
      nameOf: (index: string) => `test_${index}_index`,
      client: {
        mget: vi.fn(async () => {
          throw new Error('cluster is yellow');
        }),
      },
    };

    const { documents } = await embedder(broken as never, ai).attach('business', [
      searchDocument(),
    ]);

    // The opposite direction would reuse a vector that may not be there.
    expect(documents[0]?.embedding).toEqual(vectorFor(1));
  });
});

/* ------------------------------------------------------------- the rebuild */

function buildRebuild(index: FakeSearchIndex, source?: FakeDocumentSource) {
  const registry = new SearchDocumentRegistry();
  if (source !== undefined) registry.register(source);
  const config = new FakeSearchConfig();
  const embed = { begin: vi.fn(), settings: vi.fn(), attach: vi.fn() };
  return {
    config,
    embed,
    service: new RebuildService(registry, index as never, embed as never, config as never),
  };
}

/** `FakeSearchIndex` plus the four methods only a rebuild calls. */
function rebuildableIndex(): FakeSearchIndex & {
  created: string[];
  promoted: { index: string; name: string }[];
  dropped: string[];
  abandoned: string[];
} {
  const index = new FakeSearchIndex() as FakeSearchIndex & Record<string, unknown>;
  const created: string[] = [];
  const promoted: { index: string; name: string }[] = [];
  const dropped: string[] = [];
  const abandoned: string[] = [];

  index['createBuildTarget'] = async (type: string) => {
    const name = `test_${type}_index-new`;
    created.push(name);
    return name;
  };
  index['promoteBuildTarget'] = async (type: string, name: string) => {
    promoted.push({ index: type, name });
    return [`test_${type}_index-000001`];
  };
  index['dropIndex'] = async (name: string) => {
    dropped.push(name);
  };
  index['abandonBuildTarget'] = async (_type: string, name: string) => {
    abandoned.push(name);
  };
  index['refreshIndex'] = async () => undefined;

  return Object.assign(index, { created, promoted, dropped, abandoned }) as never;
}

describe('RebuildService', () => {
  it('writes only into the index it is building, then promotes it and drops the old one', async () => {
    const index = rebuildableIndex();
    const source = new FakeDocumentSource('business', [searchDocument()]);
    const { service } = buildRebuild(index, source);

    const outcome = await service.rebuild('business', 0);

    expect(index.created).toEqual(['test_business_index-new']);
    // Every write names the target: the walk must not dual-write, or a rebuild
    // would do twice the work of the reindex it replaces.
    expect(index.bulks.every((bulk) => bulk.target === 'test_business_index-new')).toBe(true);
    expect(index.promoted).toEqual([{ index: 'business', name: 'test_business_index-new' }]);
    expect(index.dropped).toEqual(['test_business_index-000001']);
    expect(outcome).toMatchObject({ written: 1, target: 'test_business_index-new' });
  });

  it('leaves the alias where it was and deletes the half-built index when the walk fails', async () => {
    const index = rebuildableIndex();
    const source = new FakeDocumentSource('business', [searchDocument()]);
    const { service } = buildRebuild(index, source);
    index.bulk = async () => {
      throw new Error('the cluster went away');
    };

    await expect(service.rebuild('business', 0)).rejects.toThrow('the cluster went away');

    // A failed rebuild costs a wasted index and no availability.
    expect(index.promoted).toEqual([]);
    expect(index.abandoned).toEqual(['test_business_index-new']);
  });

  it('never empties an index the administrator turned off', async () => {
    const index = rebuildableIndex();
    const { config, service } = buildRebuild(
      index,
      new FakeDocumentSource('business', [searchDocument()]),
    );
    config.set('search.index_rules', {
      business: false,
      product: true,
      group: true,
      event: true,
      people: true,
    });

    expect(await service.rebuild('business', 0)).toMatchObject({ skipped: 'disabled' });
    expect(index.created).toEqual([]);
  });

  it('does nothing for an index no module claims', async () => {
    const index = rebuildableIndex();
    const { service } = buildRebuild(index);

    expect(await service.rebuild('group', 0)).toMatchObject({ skipped: 'no_source' });
    expect(index.created).toEqual([]);
  });

  it('waits twice the write-target cache lifetime before it walks, by default', () => {
    // The whole of why a rebuild loses nothing: every cache entry read from the
    // walk onwards was populated *after* the building alias was created. The
    // tests above pass 0 so they do not sleep for a property they are not
    // asserting; this is the one that asserts it.
    expect(REBUILD_DUAL_WRITE_SETTLE_MS).toBe(2 * BUILD_TARGET_CACHE_MS);
  });

  it('forgets a previous run’s refusal, so a retry asks the vendor again', async () => {
    const index = rebuildableIndex();
    const { embed, service } = buildRebuild(
      index,
      new FakeDocumentSource('business', [searchDocument()]),
    );

    await service.rebuild('business', 0);

    expect(embed.begin).toHaveBeenCalledTimes(1);
  });
});
