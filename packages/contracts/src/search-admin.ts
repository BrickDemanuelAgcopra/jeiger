/**
 * The Super Admin's search views — `GET /admin/search/settings` and the
 * reindex/rebuild acknowledgement (feature map §5, §40 Discovery; P95 ·
 * TASK-095).
 *
 * `SearchSettingsResponse` is a Nest DTO class with no zod twin, and P83b's
 * route had no caller until Discovery ▸ Search. A response nothing parses with
 * drifts silently (P51), so the console parses with this — composed from the
 * very schemas `ConfigStore` validates each key with, which is what makes the
 * view unable to disagree with the catalogue about a field's shape.
 *
 * `rankingWeights` is `null` when no `ranking.weights` row exists — the shipped
 * state, meaning "relevance only" (PRD §12 q571) — and a console must draw that
 * differently from six zeros.
 */

import { z } from 'zod';

import {
  SearchEntityTypeSchema,
  SearchIndexRulesSchema,
  SearchSynonymsSchema,
  SearchVectorSchema,
  TypoToleranceSchema,
} from './search.js';
import { SearchRankingScalesSchema, SearchRankingWeightsSchema } from './search-ranking.js';
import {
  SearchHybridSchema,
  SearchNaturalLanguageSchema,
  SearchSuggestionsSettingsSchema,
  SearchVoiceSchema,
} from './search-semantic.js';

export const AdminSearchSettingsSchema = z
  .object({
    synonyms: SearchSynonymsSchema,
    typoTolerance: TypoToleranceSchema,
    indexRules: SearchIndexRulesSchema,
    vector: SearchVectorSchema,
    featuredSlotsMax: z.int().nonnegative(),
    openNowHorizonDays: z.int().positive(),
    hybrid: SearchHybridSchema,
    naturalLanguage: SearchNaturalLanguageSchema,
    voice: SearchVoiceSchema,
    suggestions: SearchSuggestionsSettingsSchema,
    rankingWeights: SearchRankingWeightsSchema.nullable(),
    rankingScales: SearchRankingScalesSchema,
  })
  .strict();
export type AdminSearchSettings = z.infer<typeof AdminSearchSettingsSchema>;

/** `POST /admin/search/reindex` and `…/rebuild` answer 202 with the queued job. */
export const SearchReindexAcceptedSchema = z
  .object({ jobId: z.string(), indexes: z.array(SearchEntityTypeSchema) })
  .strict();
export type SearchReindexAccepted = z.infer<typeof SearchReindexAcceptedSchema>;

/** Both jobs' body: which indexes (all when absent) and why — audited. */
export const SearchReindexRequestSchema = z
  .object({
    indexes: z.array(SearchEntityTypeSchema).min(1).max(5).optional(),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();
export type SearchReindexRequest = z.infer<typeof SearchReindexRequestSchema>;
