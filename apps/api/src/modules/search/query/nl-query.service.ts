/**
 * "cheap italian near me open now" → a `SearchQuery` (`SRCH-2`; feature map §5
 * row 3 "natural-language … search", "Search LLM"; ADR-092).
 *
 * ## It is a shortcut to the filter panel, not a second query language
 *
 * Everything the model may emit is a filter `SearchQuerySchema` already has,
 * and everything it emits is **resolved against what this deployment actually
 * carries** before it becomes one — `readSearchInterpretation` in
 * `@jeiger/contracts` is that rule, and it is `QA-1`'s citation rule applied to
 * filters. A model asked for a category will occasionally answer with a
 * plausible one the taxonomy does not have; a filter built from it matches
 * nothing while looking exactly like a filter the reader chose. So the model
 * names **slugs and names** rather than ids it would have to invent, what does
 * not resolve is dropped, and the interpretation is **returned to the client**
 * so the reader can see what was assumed and take it back off.
 *
 * ## Explicit always wins
 *
 * `mergeInterpretation` fills only what the caller left silent. A reader who
 * removed the "open now" chip and searched again must not have it inferred
 * back, and a client that sent `types=event` is stating something a phrase
 * cannot override.
 *
 * ## Every failure is the search the caller asked for
 *
 * Off, no prompt registered, refused by `can()`, out of daily budget, too slow,
 * prose instead of JSON, an interpretation that resolved to nothing — all of
 * them answer `null`, and the caller searches the phrase as typed. There is
 * nothing a reader could do about any of them, and this is a *search*: the
 * result of not understanding the sentence is the same result the platform gave
 * before P83b.
 *
 * ## It ships live and does nothing
 *
 * `search.nl` defaults to `enabled` with a prompt key `ai_prompts` does not
 * carry, so the engine refuses at `unknown_prompt` on a fresh deployment.
 * Writing the prompt is the only step, which is what shipping the switch off as
 * well would have cost an operator a second row to find.
 */

import { createHash } from 'node:crypto';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import {
  normaliseSearchText,
  readSearchInterpretation,
  SearchInterpretationSchema,
  type SearchInterpretation,
  type SearchInterpretationCatalogue,
} from '@jeiger/contracts';

import { AI_ENGINE, type AiCallContext, type AiEnginePort } from '../../ai/ai.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { LocationService } from '../../geo/locations/location.service.js';
import { CategoryService } from '../../taxonomy/categories/category.service.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { NL_INTERPRETATION_TTL_SECONDS, SEARCH_CACHE_PREFIXES } from '../search.constants.js';

@Injectable()
export class NaturalLanguageQueryService {
  private readonly logger = new Logger(NaturalLanguageQueryService.name);

  constructor(
    private readonly config: ConfigStore,
    private readonly categories: CategoryService,
    private readonly locations: LocationService,
    @InjectRedis('cache') private readonly cache: RedisKeyValue,
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
  ) {}

  /**
   * Interpret a phrase, or answer `null` and let it be searched as typed.
   *
   * @param region The alpha-2 country from `request.geo`, never one the caller
   * supplied: it scopes the config the parse reads and it is what a model is
   * told about "near me" resolving to a place at all.
   */
  async interpret(
    phrase: string,
    context: AiCallContext,
    region?: string,
  ): Promise<SearchInterpretation | null> {
    const scope: { region?: string } = region === undefined ? {} : { region };
    const settings = await this.config.get('search.nl', scope);
    if (!settings.enabled || this.ai === null) return null;

    const normalised = normaliseSearchText(phrase);
    if (normalised.length === 0) return null;

    const key = this.keyFor(normalised, region);
    const cached = await this.readCached(key);
    if (cached !== null) return cached;

    if (!(await this.ai.isEnabled())) return null;

    const raw = await this.ask(settings.promptKey, settings.timeoutMs, normalised, context);
    if (raw === null) return null;

    const catalogue = await this.catalogue(raw);
    const interpretation = readSearchInterpretation(raw, catalogue);
    if (interpretation === null) return null;

    await this.writeCached(key, interpretation);
    return interpretation;
  }

  /* ---------------------------------------------------------------- private */

  /**
   * The model call, raced against the configured bound.
   *
   * `run.catch(() => undefined)` so a refusal arriving after the race is not an
   * unhandled rejection — the `QaRagService` idiom, and the reason it exists:
   * `ai.timeout_ms` is sixty seconds and this is inside a search.
   */
  private async ask(
    promptKey: string,
    timeoutMs: number,
    phrase: string,
    context: AiCallContext,
  ): Promise<unknown> {
    const call = this.ai
      ?.run(promptKey, { query: phrase }, context)
      .then((answer) => answer.text)
      .catch((error: unknown) => {
        this.logger.debug(
          `no interpretation: ${error instanceof Error ? error.message : String(error)}`,
        );
        return null;
      });

    const text = await Promise.race([
      call,
      new Promise<null>((resolve) => {
        const timer = setTimeout(() => {
          resolve(null);
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);

    if (text == null) return null;

    try {
      // A model asked for JSON sometimes wraps it in prose or a fence. One
      // attempt at the object it contains, then give up — a second heuristic
      // would be a parser for whatever the model felt like saying.
      const start = text.indexOf('{');
      const end = text.lastIndexOf('}');
      if (start === -1 || end <= start) return null;
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      return null;
    }
  }

  /**
   * What the model's answer is resolved against.
   *
   * Built from **what the model actually named**, not from the phrase. That
   * ordering is the whole design: loading a catalogue up front would mean
   * either a full taxonomy per search or a prefix match on a sentence, and
   * `locations` is a GeoNames import of millions of rows — a place name can
   * only be found by looking up the name somebody said. So the model answers
   * first, and each name it produced costs one bounded lookup.
   *
   * A failing read contributes an empty map, which drops that dimension rather
   * than failing the search — the direction that loses a filter rather than a
   * page. `readSearchInterpretation` then drops whatever did not resolve.
   */
  private async catalogue(raw: unknown): Promise<SearchInterpretationCatalogue> {
    const named = raw as Record<string, unknown>;
    const [categories, locations] = await Promise.all([
      this.categorySlugs(namesIn(named['categories'])),
      this.locationNames(namesIn(named['location'])),
    ]);
    return { categorySlugs: categories, locationNames: locations };
  }

  /**
   * The categories the model named, by both spellings it plausibly used.
   *
   * The active taxonomy is read whole rather than searched per name, because it
   * is a *catalogue* — hundreds of rows an administrator curates, not a data
   * set — and one list read is cheaper than one query per name. It is also the
   * only way to match a label: a model reading "italian" in a phrase has no way
   * to know this deployment calls it "Italian Restaurant".
   */
  private async categorySlugs(names: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const slugs = new Map<string, string>();
    if (names.length === 0) return slugs;

    try {
      const wanted = new Set(names.map((name) => normaliseSearchText(name)));
      for (const category of await this.categories.list({ status: 'active' })) {
        for (const spelling of [category.name, category.slug]) {
          const key = normaliseSearchText(spelling);
          if (wanted.has(key)) slugs.set(key, category.id);
        }
      }
    } catch (error) {
      this.logger.debug(
        `no categories for an interpretation: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    return slugs;
  }

  /** One bounded prefix lookup per place the model named. */
  private async locationNames(names: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const resolved = new Map<string, string>();
    if (names.length === 0) return resolved;

    // At most `MAX_NAMED_LOCATIONS`: the schema takes one `location`, and this
    // bounds a model that answered with a list anyway.
    const wanted = names.slice(0, MAX_NAMED_LOCATIONS);
    const found = await Promise.all(wanted.map(async (name) => this.findLocation(name)));

    wanted.forEach((name, position) => {
      const location = found[position];
      if (location !== undefined) resolved.set(normaliseSearchText(name), location);
    });
    return resolved;
  }

  /**
   * One place, by exactly the name the model said — or nothing.
   *
   * Two rules, and both are about not moving a search somewhere the reader did
   * not ask about:
   *
   * **Exact, never the first prefix match.** The store's `query` is a prefix,
   * so "Lon" would resolve to London on a deployment that does not carry the
   * place the reader meant.
   *
   * **An ambiguous name is dropped.** London is in England and in Ontario, and
   * nothing in a phrase says which. Picking one would be the silent wrongness
   * this whole parse exists to avoid, and the reader can still choose a place
   * from the filter panel — which is a control that names what it is doing.
   * PRD §12 records that a country-scoped lookup would resolve more of them.
   */
  private async findLocation(name: string): Promise<string | undefined> {
    try {
      const { items } = await this.locations.list({
        query: name,
        // Feature map §4's rule: an unsupported location stays in the tree so
        // an address resolves, and is not somewhere JEIGER offers to search.
        supported: true,
        limit: MAX_NAME_MATCHES,
        offset: 0,
      });

      const wanted = normaliseSearchText(name);
      const exact = items.filter((item) => normaliseSearchText(item.name) === wanted);
      return exact.length === 1 ? exact[0]?.id : undefined;
    } catch (error) {
      this.logger.debug(
        `no location for an interpretation: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return undefined;
    }
  }

  /**
   * The cache key: the phrase and the region, hashed.
   *
   * The region is in the key because "near me" and a bare city name resolve
   * against a country-scoped geography — two markets searching one phrase mean
   * two different places. Hashed for the reason
   * `QueryEmbeddingService.keyFor` gives: a Redis key listing should not be a
   * list of what people searched for.
   */
  private keyFor(phrase: string, region?: string): string {
    const digest = createHash('sha256')
      .update(`${region ?? ''}\u0000${phrase}`, 'utf8')
      .digest('base64url');
    return `${SEARCH_CACHE_PREFIXES.interpretation}${digest}`;
  }

  private async readCached(key: string): Promise<SearchInterpretation | null> {
    try {
      const raw = await this.cache.get(key);
      if (raw === null) return null;
      const parsed = SearchInterpretationSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  private async writeCached(key: string, value: SearchInterpretation): Promise<void> {
    try {
      await this.cache.set(key, JSON.stringify(value), 'EX', NL_INTERPRETATION_TTL_SECONDS);
    } catch {
      /* Having the interpretation is the point; keeping it is a saving. */
    }
  }
}

/**
 * How many places one interpretation may name.
 *
 * `SearchInterpretationSchema` takes a single `locationId`, so this only bounds
 * a model that answered with a list. One extra lookup is cheap; ten would be a
 * model deciding how much work a search does.
 */
const MAX_NAMED_LOCATIONS = 2;

/** How many prefix matches one name is checked against for ambiguity. */
const MAX_NAME_MATCHES = 5;

/**
 * The strings under one key of a model's answer.
 *
 * A model asked for a list will sometimes answer with a bare string and asked
 * for a string will sometimes answer with a list; both are read, and anything
 * else contributes nothing. Trimmed and deduplicated, because two spellings of
 * one name would be two lookups for one answer.
 */
function namesIn(value: unknown): string[] {
  const entries = typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];
  const names: string[] = [];
  for (const entry of entries) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (trimmed.length > 0 && !names.includes(trimmed)) names.push(trimmed);
  }
  return names;
}
