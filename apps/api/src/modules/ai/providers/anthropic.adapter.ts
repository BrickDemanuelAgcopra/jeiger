/**
 * The Anthropic adapter, over `@anthropic-ai/sdk@0.125.0`.
 *
 * **Chat and vision, and nothing else.** The installed SDK exposes `messages`
 * and no endpoint that answers embeddings, transcription or synthesis, which is
 * what `PROVIDER_CAPABILITIES.anthropic` records. That is a statement about the
 * vendor rather than about JEIGER's configuration, and it is why
 * `ProviderRegistry` refuses a deployment that selects Anthropic for `embed` at
 * resolution time — the alternative is a vendor error surfacing from inside the
 * first search query somebody runs.
 *
 * Three shapes differ from the OpenAI adapter and each is read off the
 * installed types:
 *
 * - **`max_tokens` is required**, not optional. There is no implicit ceiling,
 *   which is why `AiChatRequest.maxOutputTokens` is required in the port rather
 *   than optional — a port that let it be omitted would be one this adapter
 *   could not satisfy.
 * - **`system` is a top-level parameter**, not a message role. Passing a
 *   `{role: 'system'}` turn is rejected.
 * - **The response is content *blocks***, not a string. `content` is
 *   `ContentBlock[]` and only the `text` ones carry text; a build that read
 *   `.content` as a string would produce `[object Object]`.
 */

import { Injectable, Logger } from '@nestjs/common';
import Anthropic, { APIError } from '@anthropic-ai/sdk';
import type { AiCapability, AiProviderName } from '@jeiger/contracts';
import { PROVIDER_CAPABILITIES } from '@jeiger/contracts';

import { EnvService } from '../../../env/env.service.js';
import {
  AiProviderError,
  AiProviderNotConfiguredError,
  isPlaceholderKey,
  type AiChatRequest,
  type AiChatResponse,
  type AiProviderAdapter,
} from './ai-provider.port.js';

/** The image media types the Messages API accepts. */
const SUPPORTED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

@Injectable()
export class AnthropicAdapter implements AiProviderAdapter {
  readonly name: AiProviderName = 'anthropic';

  private readonly logger = new Logger(AnthropicAdapter.name);
  private readonly client: Anthropic | null;

  constructor(private readonly env: EnvService) {
    const apiKey = this.env.optional('ANTHROPIC_API_KEY');
    if (isPlaceholderKey(apiKey)) {
      this.client = null;
      this.logger.log(
        'ANTHROPIC_API_KEY is unset; the Anthropic adapter will report itself unavailable.',
      );
      return;
    }

    // Retries off, for the reason the OpenAI adapter gives: a blind retry on an
    // expensive call doubles a bill.
    this.client = new Anthropic({ apiKey, maxRetries: 0, timeout: 60_000 });
  }

  supports(capability: AiCapability): boolean {
    return PROVIDER_CAPABILITIES.anthropic.includes(capability);
  }

  isConfigured(): boolean {
    return this.client !== null;
  }

  async chat(request: AiChatRequest): Promise<AiChatResponse> {
    const client = this.require();

    return this.call('messages.create', async () => {
      const message = await client.messages.create(
        {
          model: request.model,
          // Required, with no implicit ceiling — see the header.
          max_tokens: request.maxOutputTokens,
          // Top-level, not a message role.
          ...(request.system === undefined ? {} : { system: request.system }),
          messages: toAnthropicMessages(request),
          ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
          ...(request.topP === undefined ? {} : { top_p: request.topP }),
          ...(request.stopSequences === undefined || request.stopSequences.length === 0
            ? {}
            : { stop_sequences: [...request.stopSequences] }),
        },
        { timeout: request.timeoutMs },
      );

      return {
        // Content *blocks*: only the text ones carry text, and a build that
        // read `.content` as a string would produce `[object Object]`.
        text: message.content
          .filter((block): block is Anthropic.TextBlock => block.type === 'text')
          .map((block) => block.text)
          .join(''),
        usage: {
          inputTokens: message.usage.input_tokens,
          outputTokens: message.usage.output_tokens,
        },
        model: message.model,
      };
    });
  }

  private require(): Anthropic {
    if (this.client === null) throw new AiProviderNotConfiguredError('anthropic');
    return this.client;
  }

  /** Wraps every vendor error, keeping only the status. See the OpenAI adapter. */
  private async call<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof AiProviderNotConfiguredError) throw error;

      const status = error instanceof APIError ? (error.status ?? null) : null;
      this.logger.error(
        `anthropic ${operation} failed${status === null ? '' : ` (${status})`}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw new AiProviderError(
        'anthropic',
        operation,
        'The AI provider could not be reached.',
        status,
      );
    }
  }
}

/**
 * The port's messages, with any images folded into the last user turn as image
 * blocks.
 *
 * Base64 source rather than a URL, for the reason the OpenAI adapter gives: the
 * URL form would mean handing a third party a signed URL into JEIGER's private
 * bucket, fetched by an IP range JEIGER does not control.
 *
 * An unsupported media type is **dropped rather than sent**. The API rejects
 * the whole request for one bad block, so a call carrying four screenshots and
 * one TIFF would fail entirely; dropping the TIFF answers about the four, and
 * the drop is logged by the caller through the usage record's image count.
 */
function toAnthropicMessages(request: AiChatRequest): Anthropic.MessageParam[] {
  const images = (request.images ?? []).filter((image) =>
    SUPPORTED_IMAGE_TYPES.has(image.mimeType),
  );

  return request.messages.map((message, index) => {
    const isLastUserTurn = message.role === 'user' && index === request.messages.length - 1;
    if (!isLastUserTurn || images.length === 0) {
      return { role: message.role, content: message.content };
    }

    return {
      role: 'user' as const,
      content: [
        { type: 'text' as const, text: message.content },
        ...images.map((image) => ({
          type: 'image' as const,
          source: {
            type: 'base64' as const,
            media_type: image.mimeType as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
            data: image.data.toString('base64'),
          },
        })),
      ],
    };
  });
}
