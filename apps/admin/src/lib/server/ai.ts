import 'server-only';

/**
 * The AI console's reads (`AI-1`, feature map §33, §40 · P84d).
 *
 * Eight routes across two controllers, every one of them `@AdminOnly()` plus
 * `@RequiresPermission('permission.ai.manage')`. There is no read/write split
 * on the API side, so a screen that can see this section can see all of it.
 *
 * ## Composed schemas, because the envelopes are Nest classes
 *
 * `@jeiger/contracts` carries the *values* — `AiPromptSchema`,
 * `AiUsageBucketSchema`, `AiModelPriceSchema` — and not the response envelopes,
 * which are `@ApiProperty` classes this app cannot import. So the envelopes are
 * composed here from the catalogued pieces, the `lib/server/flags.ts` way, and
 * everything is **parsed rather than cast**: a shape the API changed fails as
 * `'unavailable'` instead of drawing a wrong figure (`lib/server/dating.ts`'s
 * rule).
 *
 * Two of the compositions are not the value schema unchanged, and both are
 * worth reading twice:
 *
 * - `AiPromptSchema` is `.strict()` and the list route answers
 *   `AiPromptWithMetaResponse`, which adds `variables` and `estimatedTokens`.
 *   Parsing the list with the bare schema would reject **every** row. It is
 *   extended, not loosened, so a third field appearing later still fails here.
 * - `AiCapabilityStatusResponse.reason` is documented as one of four strings
 *   but typed `string | null` on the wire. It is parsed as a nullable string
 *   and *rendered* through a lookup that falls back to the raw value, because a
 *   fifth reason added by the API should read as itself rather than take the
 *   panel down.
 *
 * ## The window is two UTC days, and both are required
 *
 * `ai_usage_daily`'s grain is a UTC day, so `from`/`to` are days rather than
 * instants — the API refuses anything else. `defaultWindow` is what a screen
 * uses when the operator has not chosen one.
 */

import {
  AdminReceptionistStatusSchema,
  AiCapabilitySchema,
  AiModelPriceSchema,
  AiPromptSchema,
  AiUsageBucketSchema,
  CurrencyCodeSchema,
  type AdminReceptionistStatus,
} from '@jeiger/contracts';
import { z } from 'zod';

import { type UsageWindow } from '@/lib/ai-consoles';
import { queryString, readApi, type ReadResult } from '@/lib/server/read';

/* ----------------------------------------------------------------- schemas */

const CapabilityStatusSchema = z
  .object({
    capability: AiCapabilitySchema,
    provider: z.string().nullable(),
    model: z.string().nullable(),
    available: z.boolean(),
    reason: z.string().nullable(),
  })
  .strict();
export type AiCapabilityStatus = z.infer<typeof CapabilityStatusSchema>;

const StatusSchema = z
  .object({ enabled: z.boolean(), capabilities: z.array(CapabilityStatusSchema) })
  .strict();
export type AiStatus = z.infer<typeof StatusSchema>;

const ModelsSchema = z
  .object({
    capabilities: z.array(CapabilityStatusSchema),
    pricing: z.array(AiModelPriceSchema.extend({ model: z.string() })),
  })
  .strict();
export type AiModels = z.infer<typeof ModelsSchema>;

const TotalsSchema = z
  .object({
    calls: z.number(),
    errors: z.number(),
    inputTokens: z.number(),
    outputTokens: z.number(),
    costMicros: z.number(),
    currency: CurrencyCodeSchema,
  })
  .strict();

const UsageReportSchema = z
  .object({
    from: z.string(),
    to: z.string(),
    totals: TotalsSchema,
    currencies: z.array(CurrencyCodeSchema),
    byDay: z.array(AiUsageBucketSchema),
    byPrompt: z.array(AiUsageBucketSchema),
    byModel: z.array(AiUsageBucketSchema),
    byUser: z.array(AiUsageBucketSchema),
  })
  .strict();
export type AiUsageReport = z.infer<typeof UsageReportSchema>;

const ErrorBucketSchema = AiUsageBucketSchema.extend({ errorRate: z.number() });
export type AiErrorBucket = z.infer<typeof ErrorBucketSchema>;

/** See the header: the list route adds two fields the value schema has not. */
const PromptWithMetaSchema = AiPromptSchema.extend({
  variables: z.array(z.string()),
  estimatedTokens: z.number(),
});
export type AiPromptWithMeta = z.infer<typeof PromptWithMetaSchema>;

const PreviewSchema = z
  .object({
    text: z.string(),
    redactions: z.record(z.string(), z.number()),
    estimatedTokens: z.number(),
    maxInputTokens: z.number(),
    withinLimit: z.boolean(),
  })
  .strict();
export type AiPromptPreview = z.infer<typeof PreviewSchema>;

/* ------------------------------------------------------------------- reads */

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const outcome = schema.safeParse(result.data);
  return outcome.success ? { ok: true, data: outcome.data } : { ok: false, reason: 'unavailable' };
}

export async function aiStatus(): Promise<ReadResult<AiStatus>> {
  return parsed(await readApi<unknown>('/admin/ai/status'), StatusSchema);
}

export async function aiModels(): Promise<ReadResult<AiModels>> {
  return parsed(await readApi<unknown>('/admin/ai/models'), ModelsSchema);
}

export async function aiUsage(window: UsageWindow): Promise<ReadResult<AiUsageReport>> {
  return parsed(
    await readApi<unknown>(`/admin/ai/usage${queryString({ ...window })}`),
    UsageReportSchema,
  );
}

export async function aiErrors(window: UsageWindow): Promise<ReadResult<readonly AiErrorBucket[]>> {
  return parsed(
    await readApi<unknown>(`/admin/ai/errors${queryString({ ...window })}`),
    z.array(ErrorBucketSchema),
  );
}

export async function listPrompts(): Promise<ReadResult<readonly AiPromptWithMeta[]>> {
  return parsed(await readApi<unknown>('/admin/ai/prompts'), z.array(PromptWithMetaSchema));
}

export async function promptKeys(): Promise<ReadResult<readonly string[]>> {
  return parsed(await readApi<unknown>('/admin/ai/prompts/keys'), z.array(z.string()));
}

/** Every version of one key, newest first. 404 where the key has none. */
export async function promptHistory(key: string): Promise<ReadResult<readonly AiPromptWithMeta[]>> {
  return parsed(
    await readApi<unknown>(`/admin/ai/prompts/${encodeURIComponent(key)}/history`),
    z.array(PromptWithMetaSchema),
  );
}

/**
 * P99d · AI ▸ Receptionist/Host: whether each telephony provider can take a
 * call in this deployment, and two counts. Parsed with the contracts' own
 * `.strict()` wire schema — it is a contracts type, not a Nest class.
 */
export async function receptionistStatus(): Promise<ReadResult<AdminReceptionistStatus>> {
  return parsed(await readApi<unknown>('/admin/ai/receptionist'), AdminReceptionistStatusSchema);
}
