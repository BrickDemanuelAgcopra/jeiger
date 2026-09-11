/**
 * The Google adapter, over `@google/genai@2.22.0`.
 *
 * Google's shape differs from the other two more than they differ from each
 * other, and every difference below is read off the installed
 * `dist/node/node.d.ts`:
 *
 * - **There is one generation endpoint.** `models.generateContent` answers
 *   chat, vision, transcription *and* synthesis — an audio part in `contents`
 *   is how transcription works, and `config.responseModalities: ['AUDIO']` with
 *   a `speechConfig` is how synthesis does. That is why
 *   `PROVIDER_CAPABILITIES.google` lists all five while the adapter has one
 *   real call underneath four methods.
 * - **Parameters live in `config`, camelCased.** `maxOutputTokens`,
 *   `stopSequences`, `systemInstruction` — not the snake_case the other two
 *   want, and not top-level.
 * - **`response.text` is a getter, not a field**, and it is `string |
 *   undefined`. Destructuring the response loses it.
 * - **Usage is `usageMetadata`**, with every field optional:
 *   `promptTokenCount` and `candidatesTokenCount`.
 * - **`embedContent` takes `contents` (plural)** and answers
 *   `{embeddings?: [{values?: number[]}]}` — two levels of optionality, both of
 *   which have to be handled or a missing vector becomes `undefined` in a
 *   float array.
 *
 * ## Transcription and synthesis are marked unsupported here
 *
 * Both are *possible* through `generateContent`, and neither is implemented.
 * The reason is the one this whole prompt rests on: P27 ships no product
 * feature, so there is no caller to design against — and an audio pipeline
 * built with no consumer would fix the wrong choices about sample rate,
 * chunking and voice catalogue. P99 (the AI receptionist) is the first caller
 * of either, and it should make them. `supports()` therefore answers **false**
 * for both, so a deployment that selects Google for `transcribe` is refused at
 * resolution time rather than at call time. PRD §12 records the gap.
 */

import { Injectable, Logger } from '@nestjs/common';
import { GoogleGenAI } from '@google/genai';
import type { AiCapability, AiProviderName } from '@jeiger/contracts';

import { EnvService } from '../../../env/env.service.js';
import {
  AiProviderError,
  AiProviderNotConfiguredError,
  isPlaceholderKey,
  type AiChatRequest,
  type AiChatResponse,
  type AiEmbedRequest,
  type AiEmbedResponse,
  type AiProviderAdapter,
} from './ai-provider.port.js';

/**
 * What this adapter actually answers today.
 *
 * Deliberately narrower than `PROVIDER_CAPABILITIES.google`, which states what
 * the *vendor* offers. The two are different questions and conflating them
 * would mean either claiming an unimplemented capability or understating what
 * the vendor can do. See the header.
 */
const IMPLEMENTED: ReadonlySet<AiCapability> = new Set<AiCapability>(['chat', 'embed', 'vision']);

@Injectable()
export class GoogleAdapter implements AiProviderAdapter {
  readonly name: AiProviderName = 'google';

  private readonly logger = new Logger(GoogleAdapter.name);
  private readonly client: GoogleGenAI | null;

  constructor(private readonly env: EnvService) {
    const apiKey = this.env.optional('GOOGLE_AI_API_KEY');
    if (isPlaceholderKey(apiKey)) {
      this.client = null;
      this.logger.log(
        'GOOGLE_AI_API_KEY is unset; the Google adapter will report itself unavailable.',
      );
      return;
    }

    this.client = new GoogleGenAI({ apiKey });
  }

  supports(capability: AiCapability): boolean {
    return IMPLEMENTED.has(capability);
  }

  isConfigured(): boolean {
    return this.client !== null;
  }

  async chat(request: AiChatRequest): Promise<AiChatResponse> {
    const client = this.require();

    return this.call('models.generateContent', async () => {
      const response = await client.models.generateContent({
        model: request.model,
        contents: toGoogleContents(request),
        config: {
          maxOutputTokens: request.maxOutputTokens,
          ...(request.system === undefined ? {} : { systemInstruction: request.system }),
          ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
          ...(request.topP === undefined ? {} : { topP: request.topP }),
          ...(request.stopSequences === undefined || request.stopSequences.length === 0
            ? {}
            : { stopSequences: [...request.stopSequences] }),
          // The SDK takes an `AbortSignal`; the timeout is the caller's bound
          // and this is the only way to communicate it.
          abortSignal: AbortSignal.timeout(request.timeoutMs),
        },
      });

      return {
        // A getter returning `string | undefined`. Destructuring loses it.
        text: response.text ?? '',
        usage: {
          inputTokens: response.usageMetadata?.promptTokenCount ?? 0,
          outputTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
        },
        model: request.model,
      };
    });
  }

  async embed(request: AiEmbedRequest): Promise<AiEmbedResponse> {
    const client = this.require();

    return this.call('models.embedContent', async () => {
      const response = await client.models.embedContent({
        model: request.model,
        // `contents`, plural — the SDK takes a list even for one input.
        contents: [...request.input],
        config: {
          ...(request.dimensions === undefined ? {} : { outputDimensionality: request.dimensions }),
          abortSignal: AbortSignal.timeout(request.timeoutMs),
        },
      });

      const embeddings = response.embeddings ?? [];
      if (embeddings.length !== request.input.length) {
        // Positional matching is how P83 will pair vectors with its inputs, so
        // a short answer is an error rather than something to pad.
        throw new AiProviderError(
          'google',
          'models.embedContent',
          `Asked for ${request.input.length} embeddings and received ${embeddings.length}.`,
        );
      }

      return {
        // Two levels of optionality, both handled: a missing vector would
        // otherwise become `undefined` inside a float array.
        vectors: embeddings.map((embedding) => embedding.values ?? []),
        usage: {
          // The embeddings endpoint reports no token usage; the input length is
          // what a caller can attribute cost by, and inventing a token count
          // here would put a number on a cost report that nothing produced.
          inputTokens: 0,
          outputTokens: 0,
        },
        model: request.model,
      };
    });
  }

  private require(): GoogleGenAI {
    if (this.client === null) throw new AiProviderNotConfiguredError('google');
    return this.client;
  }

  /** Wraps every vendor error. See the OpenAI adapter for why the status survives. */
  private async call<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof AiProviderNotConfiguredError || error instanceof AiProviderError) {
        throw error;
      }

      this.logger.error(
        `google ${operation} failed: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw new AiProviderError('google', operation, 'The AI provider could not be reached.');
    }
  }
}

/**
 * The port's messages as Google's `Content[]`.
 *
 * Google names the assistant role `model`, and images are `inlineData` parts
 * with base64 bytes — inline rather than a file URI, for the reason the other
 * two adapters give: the alternative hands a third party a signed URL into
 * JEIGER's private bucket.
 */
function toGoogleContents(request: AiChatRequest): {
  role: string;
  parts: ({ text: string } | { inlineData: { mimeType: string; data: string } })[];
}[] {
  const images = request.images ?? [];

  return request.messages.map((message, index) => {
    const isLastUserTurn = message.role === 'user' && index === request.messages.length - 1;
    const parts: ({ text: string } | { inlineData: { mimeType: string; data: string } })[] = [
      { text: message.content },
    ];

    if (isLastUserTurn) {
      for (const image of images) {
        parts.push({
          inlineData: { mimeType: image.mimeType, data: image.data.toString('base64') },
        });
      }
    }

    // `model`, not `assistant`.
    return { role: message.role === 'assistant' ? 'model' : 'user', parts };
  });
}
