/**
 * The OpenAI-compatible adapter, over `openai@7.15.0`.
 *
 * "OpenAI-**compatible**" is what the P27 prompt asks for and what this is:
 * the client takes a `baseURL`, so the same adapter serves Azure OpenAI, a
 * self-hosted vLLM, an OpenRouter gateway or anything else speaking the same
 * wire format. That is why there are three adapters rather than a dozen —
 * most of the market is this shape.
 *
 * Every call below was written against the installed `.d.ts`, and three of
 * them are not what an older habit would write:
 *
 * - **`max_completion_tokens`, not `max_tokens`.** The latter is deprecated for
 *   chat completions and is rejected outright by the reasoning models, which is
 *   the class of model anything interesting runs on.
 * - **`audio.speech.create` answers a web `Response`**, not a buffer — so the
 *   bytes come from `await response.arrayBuffer()`. A build that returned the
 *   response object would typecheck and hand every caller something unusable.
 * - **`toFile` is exported from the package root** and is how a `Buffer`
 *   becomes the `Uploadable` a transcription needs. Constructing a `File` by
 *   hand works on Node 20+ and is exactly the kind of thing that breaks on a
 *   runtime change.
 *
 * ## Usage is reported, not estimated
 *
 * `usage` comes back on the response for chat and embeddings and is passed
 * through untouched. It is **absent** for speech and transcription, which
 * OpenAI bills per second and per character rather than per token — so those
 * two report zeros and the cost dashboard shows them as unpriced. Inventing a
 * token count there would be a number on a cost report that nothing produced.
 * PRD §12.
 */

import { Injectable, Logger } from '@nestjs/common';
import OpenAI, { APIError, toFile } from 'openai';
import type { AiCapability, AiProviderName } from '@jeiger/contracts';
import { PROVIDER_CAPABILITIES } from '@jeiger/contracts';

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
  type AiSpeakRequest,
  type AiSpeakResponse,
  type AiTranscribeRequest,
  type AiTranscribeResponse,
} from './ai-provider.port.js';

/** What a vendor that bills by the second reports instead of tokens. */
const NO_TOKEN_USAGE = { inputTokens: 0, outputTokens: 0 } as const;

@Injectable()
export class OpenAiAdapter implements AiProviderAdapter {
  readonly name: AiProviderName = 'openai';

  private readonly logger = new Logger(OpenAiAdapter.name);
  private readonly client: OpenAI | null;

  constructor(private readonly env: EnvService) {
    const apiKey = this.env.optional('OPENAI_API_KEY');
    if (isPlaceholderKey(apiKey)) {
      this.client = null;
      this.logger.log(
        'OPENAI_API_KEY is unset; the OpenAI adapter will report itself unavailable.',
      );
      return;
    }

    this.client = new OpenAI({
      apiKey,
      /*
       * Retries off. An AI call is expensive and a blind retry doubles a bill —
       * the same reason `StripeClient` sets `maxNetworkRetries: 0`. Retrying is
       * the caller's decision, where it is visible and bounded.
       */
      maxRetries: 0,
      // Overridden per request from `ai.timeout_ms`; this is only the floor for
      // a call that somehow arrives without one.
      timeout: 60_000,
    });
  }

  supports(capability: AiCapability): boolean {
    return PROVIDER_CAPABILITIES.openai.includes(capability);
  }

  isConfigured(): boolean {
    return this.client !== null;
  }

  async chat(request: AiChatRequest): Promise<AiChatResponse> {
    const client = this.require();

    return this.call('chat.completions.create', async () => {
      const completion = await client.chat.completions.create(
        {
          model: request.model,
          messages: [
            ...(request.system === undefined
              ? []
              : [{ role: 'system' as const, content: request.system }]),
            ...toOpenAiMessages(request),
          ],
          // Not `max_tokens`: deprecated for chat completions and rejected by
          // the reasoning models.
          max_completion_tokens: request.maxOutputTokens,
          ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
          ...(request.topP === undefined ? {} : { top_p: request.topP }),
          ...(request.stopSequences === undefined || request.stopSequences.length === 0
            ? {}
            : { stop: [...request.stopSequences] }),
        },
        { timeout: request.timeoutMs },
      );

      const choice = completion.choices[0];
      return {
        text: choice?.message.content ?? '',
        usage: {
          inputTokens: completion.usage?.prompt_tokens ?? 0,
          outputTokens: completion.usage?.completion_tokens ?? 0,
        },
        model: completion.model,
      };
    });
  }

  async embed(request: AiEmbedRequest): Promise<AiEmbedResponse> {
    const client = this.require();

    return this.call('embeddings.create', async () => {
      const response = await client.embeddings.create(
        {
          model: request.model,
          input: [...request.input],
          ...(request.dimensions === undefined ? {} : { dimensions: request.dimensions }),
          // `float` explicitly: the default is float today and `base64` would
          // hand P83 a string where it expects numbers.
          encoding_format: 'float',
        },
        { timeout: request.timeoutMs },
      );

      return {
        // Sorted by `index`, because the API documents the order as unspecified
        // and P83 matches vectors back to its inputs positionally.
        vectors: response.data
          .toSorted((left, right) => left.index - right.index)
          .map((entry) => entry.embedding),
        usage: {
          inputTokens: response.usage.prompt_tokens,
          outputTokens: 0,
        },
        model: response.model,
      };
    });
  }

  async transcribe(request: AiTranscribeRequest): Promise<AiTranscribeResponse> {
    const client = this.require();

    return this.call('audio.transcriptions.create', async () => {
      const file = await toFile(request.audio, `audio.${extensionFor(request.mimeType)}`, {
        type: request.mimeType,
      });

      const transcription = await client.audio.transcriptions.create(
        {
          file,
          model: request.model,
          ...(request.language === undefined ? {} : { language: request.language }),
        },
        { timeout: request.timeoutMs },
      );

      // Billed per second of audio rather than per token — see the header.
      return { text: transcription.text, usage: NO_TOKEN_USAGE, model: request.model };
    });
  }

  async speak(request: AiSpeakRequest): Promise<AiSpeakResponse> {
    const client = this.require();

    return this.call('audio.speech.create', async () => {
      const response = await client.audio.speech.create(
        {
          model: request.model,
          input: request.text,
          voice: request.voice,
          response_format: 'mp3',
        },
        { timeout: request.timeoutMs },
      );

      // A web `Response`, not a buffer. A build that returned it would
      // typecheck and hand every caller something unusable.
      return {
        audio: Buffer.from(await response.arrayBuffer()),
        mimeType: 'audio/mpeg',
        usage: NO_TOKEN_USAGE,
        model: request.model,
      };
    });
  }

  private require(): OpenAI {
    if (this.client === null) throw new AiProviderNotConfiguredError('openai');
    return this.client;
  }

  /**
   * Wrap every vendor error, keeping only the status.
   *
   * A vendor error carries request ids, a `raw` payload and sometimes a
   * fragment of the prompt. None of that belongs in a JEIGER response or an
   * error log — but the status is what tells an operator "your key is wrong"
   * from "you are rate limited", so it survives.
   */
  private async call<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof AiProviderNotConfiguredError) throw error;

      const status = error instanceof APIError ? (error.status ?? null) : null;
      this.logger.error(
        `openai ${operation} failed${status === null ? '' : ` (${status})`}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw new AiProviderError(
        'openai',
        operation,
        'The AI provider could not be reached.',
        status,
      );
    }
  }
}

/**
 * A request's messages, with any images folded into the last user turn.
 *
 * Vision is `chat` with image parts rather than a separate endpoint, which is
 * why `AiCapability` has `vision` and `AiProviderAdapter` does not: the port's
 * `chat` takes `images` and the registry resolves the capability.
 */
function toOpenAiMessages(
  request: AiChatRequest,
): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
  const images = request.images ?? [];

  return request.messages.map((message, index) => {
    const isLastUserTurn = message.role === 'user' && index === request.messages.length - 1;
    if (!isLastUserTurn || images.length === 0) {
      return message.role === 'assistant'
        ? { role: 'assistant' as const, content: message.content }
        : { role: 'user' as const, content: message.content };
    }

    return {
      role: 'user' as const,
      content: [
        { type: 'text' as const, text: message.content },
        ...images.map((image) => ({
          type: 'image_url' as const,
          image_url: { url: toDataUrl(image.data, image.mimeType) },
        })),
      ],
    };
  });
}

/**
 * A data URL, because the alternative is worse.
 *
 * The API also accepts an `https://` URL it fetches itself — which would mean
 * JEIGER handing a third party a signed URL into its private bucket, and that
 * URL being fetched by an IP range JEIGER does not control. Inline bytes cost
 * a third more on the wire and keep the bucket private.
 */
function toDataUrl(data: Buffer, mimeType: string): string {
  return `data:${mimeType};base64,${data.toString('base64')}`;
}

/** A filename extension the API will accept for an upload. */
function extensionFor(mimeType: string): string {
  switch (mimeType) {
    case 'audio/mpeg':
      return 'mp3';
    case 'audio/wav':
    case 'audio/x-wav':
      return 'wav';
    case 'audio/webm':
      return 'webm';
    case 'audio/mp4':
    case 'audio/m4a':
      return 'm4a';
    case 'audio/ogg':
      return 'ogg';
    default:
      // The API infers from the bytes when the extension is unhelpful; `mp3` is
      // the safest guess and a wrong one produces a clear vendor error rather
      // than a silently wrong transcript.
      return 'mp3';
  }
}
