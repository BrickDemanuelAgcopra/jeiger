/**
 * The three AI provider adapters (`AI-1`, PDD §4 `ai`).
 *
 * `ai.service.test.ts` covers the four gates above these — the kill switch, the
 * quota, the guardrails, the cost record — through a fake adapter. Nothing
 * reached the adapters themselves, and they are the only place in the module
 * where three vendors' wire formats are written down. Each one is a translation
 * with a documented reason for every difference, and a translation nothing checks
 * is a comment.
 *
 * What is asserted, for all three:
 *
 * 1. **The request is the one the installed SDK documents.** OpenAI takes
 *    `max_completion_tokens` (`max_tokens` is deprecated for chat and *rejected*
 *    by reasoning models); Anthropic takes `max_tokens` and puts `system` at the
 *    top level rather than as a message role; Google calls the assistant role
 *    `model` and carries the timeout as an `AbortSignal`.
 * 2. **Images are inline base64, never a URL.** All three APIs accept a URL they
 *    fetch themselves, which would mean handing a vendor a signed URL into
 *    JEIGER's private bucket, fetched from an IP range JEIGER does not control.
 *    Anthropic additionally *drops* a media type it cannot accept, because it
 *    rejects the whole request for one bad block.
 * 3. **Usage is reported, never estimated.** Speech and transcription report
 *    zeros because OpenAI bills them per second and per character; Google's
 *    embeddings endpoint reports none at all. A token count invented here would
 *    be a number on a cost report that nothing produced.
 * 4. **No vendor error shape escapes.** A provider error carries request ids, a
 *    `raw` payload and sometimes a fragment of the prompt. Only the HTTP status
 *    survives, because that is what tells an operator "your key is wrong" from
 *    "you are rate limited".
 *
 * The SDK client is replaced on the private field after construction, for the
 * reason `stripe.client.test.ts` gives: these constructors perform no I/O, so a
 * factory parameter would be a seam with no purpose but a test.
 */

import { APIError as AnthropicApiError } from '@anthropic-ai/sdk';
import { APIError as OpenAiApiError } from 'openai';
import { describe, expect, it, vi } from 'vitest';

import { AnthropicAdapter } from '../../../src/modules/ai/providers/anthropic.adapter.js';
import { GoogleAdapter } from '../../../src/modules/ai/providers/google.adapter.js';
import { OpenAiAdapter } from '../../../src/modules/ai/providers/openai.adapter.js';
import {
  AiProviderError,
  AiProviderNotConfiguredError,
} from '../../../src/modules/ai/providers/ai-provider.port.js';

/** An `EnvService` whose `optional()` answers one value. */
const env = (key: string | undefined): never => ({ optional: () => key }) as never;

const CHAT = {
  model: 'a-model',
  messages: [{ role: 'user' as const, content: 'Hello' }],
  maxOutputTokens: 256,
  timeoutMs: 5_000,
};

/** Replace an adapter's private client and silence its logger. */
const withClient = <T extends object>(adapter: T, client: unknown): T => {
  (adapter as unknown as { client: unknown }).client = client;
  const logger = (
    adapter as unknown as { logger: { error: (m: string) => void; log: (m: string) => void } }
  ).logger;
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  return adapter;
};

/*
 * ---------------------------------------------------------------------------
 * Configuration, which is the same argument in all three
 * ---------------------------------------------------------------------------
 */

describe('configuration', () => {
  it.each([
    ['openai', () => new OpenAiAdapter(env(undefined))],
    ['anthropic', () => new AnthropicAdapter(env(undefined))],
    ['google', () => new GoogleAdapter(env(undefined))],
  ] as const)('%s reports itself unavailable with no key', (_name, build) => {
    expect(build().isConfigured()).toBe(false);
  });

  it.each(['replace_me', 'sk-replace_me', 'CHANGEME', 'your-key-here', 'your_key', ''])(
    'treats %s as a placeholder rather than trying it',
    (key) => {
      expect(new OpenAiAdapter(env(key)).isConfigured()).toBe(false);
    },
  );

  it('is configured with a key that is not a placeholder', () => {
    expect(new OpenAiAdapter(env('sk-live-abc123')).isConfigured()).toBe(true);
    expect(new AnthropicAdapter(env('sk-ant-abc123')).isConfigured()).toBe(true);
    expect(new GoogleAdapter(env('AIza-abc123')).isConfigured()).toBe(true);
  });

  it('refuses every call when unconfigured, naming the provider', async () => {
    const openai = new OpenAiAdapter(env(undefined));

    await expect(openai.chat(CHAT)).rejects.toBeInstanceOf(AiProviderNotConfiguredError);
    await expect(
      openai.embed({ model: 'm', input: ['a'], timeoutMs: 1_000 }),
    ).rejects.toBeInstanceOf(AiProviderNotConfiguredError);
    await expect(new AnthropicAdapter(env(undefined)).chat(CHAT)).rejects.toBeInstanceOf(
      AiProviderNotConfiguredError,
    );
    await expect(new GoogleAdapter(env(undefined)).chat(CHAT)).rejects.toBeInstanceOf(
      AiProviderNotConfiguredError,
    );
  });

  it('answers the vendor capability list, except Google which answers what is built', () => {
    // `PROVIDER_CAPABILITIES.google` states what the *vendor* offers;
    // `supports()` answers what this adapter implements. Conflating them would
    // claim an unimplemented capability.
    const openai = new OpenAiAdapter(env('sk-live'));
    for (const capability of ['chat', 'embed', 'vision', 'transcribe', 'speak'] as const) {
      expect(openai.supports(capability), capability).toBe(true);
    }

    const anthropic = new AnthropicAdapter(env('sk-ant'));
    expect(anthropic.supports('chat')).toBe(true);
    expect(anthropic.supports('vision')).toBe(true);
    expect(anthropic.supports('embed')).toBe(false);

    const google = new GoogleAdapter(env('AIza'));
    expect(google.supports('chat')).toBe(true);
    expect(google.supports('embed')).toBe(true);
    expect(google.supports('vision')).toBe(true);
    // Possible through `generateContent` and deliberately not built: P99 is the
    // first caller and should design the audio pipeline.
    expect(google.supports('transcribe')).toBe(false);
    expect(google.supports('speak')).toBe(false);
  });
});

/*
 * ---------------------------------------------------------------------------
 * OpenAI
 * ---------------------------------------------------------------------------
 */

const completion = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  choices: [{ message: { content: 'Hi there' } }],
  usage: { prompt_tokens: 11, completion_tokens: 3 },
  model: 'gpt-served',
  ...over,
});

describe('the OpenAI adapter', () => {
  const adapterWith = (
    sdk: Record<string, unknown>,
  ): { adapter: OpenAiAdapter; calls: unknown[][] } => {
    const calls: unknown[][] = [];
    const record =
      (result: unknown) =>
      async (...args: unknown[]) => {
        calls.push(args);
        return result;
      };

    const client = {
      chat: { completions: { create: record(sdk['chat']) } },
      embeddings: { create: record(sdk['embed']) },
      audio: {
        transcriptions: { create: record(sdk['transcribe']) },
        speech: { create: record(sdk['speak']) },
      },
    };

    return { adapter: withClient(new OpenAiAdapter(env('sk-live')), client), calls };
  };

  it('sends max_completion_tokens, not max_tokens', async () => {
    const { adapter, calls } = adapterWith({ chat: completion() });

    await adapter.chat(CHAT);

    expect(calls[0]?.[0]).toMatchObject({ max_completion_tokens: 256 });
    expect(calls[0]?.[0]).not.toHaveProperty('max_tokens');
    expect(calls[0]?.[1]).toEqual({ timeout: 5_000 });
  });

  it('prepends the system prompt as a message, and omits it when absent', async () => {
    const { adapter, calls } = adapterWith({ chat: completion() });

    await adapter.chat({ ...CHAT, system: 'Be brief.' });
    await adapter.chat(CHAT);

    expect((calls[0]?.[0] as { messages: unknown[] } | undefined)?.messages[0]).toEqual({
      role: 'system',
      content: 'Be brief.',
    });
    expect((calls[1]?.[0] as { messages: unknown[] } | undefined)?.messages).toHaveLength(1);
  });

  it('omits temperature, top_p and an empty stop list', async () => {
    const { adapter, calls } = adapterWith({ chat: completion() });

    await adapter.chat({ ...CHAT, stopSequences: [] });

    const sent = calls[0]?.[0] as Record<string, unknown>;
    expect(sent).not.toHaveProperty('temperature');
    expect(sent).not.toHaveProperty('top_p');
    expect(sent).not.toHaveProperty('stop');
  });

  it('sends temperature, top_p and a non-empty stop list', async () => {
    const { adapter, calls } = adapterWith({ chat: completion() });

    await adapter.chat({ ...CHAT, temperature: 0.2, topP: 0.9, stopSequences: ['\n\n'] });

    expect(calls[0]?.[0]).toMatchObject({ temperature: 0.2, top_p: 0.9, stop: ['\n\n'] });
  });

  it('answers an empty string for a completion with no choice or no content', async () => {
    const { adapter } = adapterWith({ chat: completion({ choices: [] }) });
    expect((await adapter.chat(CHAT)).text).toBe('');

    const { adapter: nullContent } = adapterWith({
      chat: completion({ choices: [{ message: { content: null } }] }),
    });
    expect((await nullContent.chat(CHAT)).text).toBe('');
  });

  it('reports the model the vendor served, not the one asked for', async () => {
    // An alias like `gpt-5` resolves to a dated snapshot, and the cost record
    // has to name what actually ran.
    const { adapter } = adapterWith({ chat: completion() });

    expect(await adapter.chat(CHAT)).toEqual({
      text: 'Hi there',
      usage: { inputTokens: 11, outputTokens: 3 },
      model: 'gpt-served',
    });
  });

  it('defaults missing usage to zero rather than reporting undefined', async () => {
    const { adapter } = adapterWith({ chat: completion({ usage: undefined }) });

    expect((await adapter.chat(CHAT)).usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });

  it('folds images into the last user turn as data URLs', async () => {
    const { adapter, calls } = adapterWith({ chat: completion() });

    await adapter.chat({
      ...CHAT,
      messages: [
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'reply' },
        { role: 'user', content: 'look at this' },
      ],
      images: [{ data: Buffer.from('PNGDATA'), mimeType: 'image/png' }],
    });

    const messages = (calls[0]?.[0] as { messages: Record<string, unknown>[] } | undefined)
      ?.messages;
    expect(messages?.[0]).toEqual({ role: 'user', content: 'first' });
    expect(messages?.[1]).toEqual({ role: 'assistant', content: 'reply' });
    // Inline bytes, not an `https://` URL into JEIGER's private bucket.
    expect(messages?.[2]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'look at this' },
        {
          type: 'image_url',
          image_url: { url: `data:image/png;base64,${Buffer.from('PNGDATA').toString('base64')}` },
        },
      ],
    });
  });

  it('leaves the messages plain when there are no images', async () => {
    const { adapter, calls } = adapterWith({ chat: completion() });

    await adapter.chat({ ...CHAT, images: [] });

    expect((calls[0]?.[0] as { messages: unknown[] } | undefined)?.messages).toEqual([
      { role: 'user', content: 'Hello' },
    ]);
  });

  it('sorts embeddings by index, because the API leaves the order unspecified', async () => {
    // P83 matches vectors back to its inputs positionally.
    const { adapter, calls } = adapterWith({
      embed: {
        data: [
          { index: 2, embedding: [0.3] },
          { index: 0, embedding: [0.1] },
          { index: 1, embedding: [0.2] },
        ],
        usage: { prompt_tokens: 9 },
        model: 'embed-served',
      },
    });

    expect(await adapter.embed({ model: 'm', input: ['a', 'b', 'c'], timeoutMs: 1_000 })).toEqual({
      vectors: [[0.1], [0.2], [0.3]],
      usage: { inputTokens: 9, outputTokens: 0 },
      model: 'embed-served',
    });
    // `float` explicitly: `base64` would hand P83 a string where it wants numbers.
    expect(calls[0]?.[0]).toMatchObject({ encoding_format: 'float', input: ['a', 'b', 'c'] });
    expect(calls[0]?.[0]).not.toHaveProperty('dimensions');
  });

  it('passes a requested dimensionality through', async () => {
    const { adapter, calls } = adapterWith({
      embed: { data: [{ index: 0, embedding: [0.1] }], usage: { prompt_tokens: 1 }, model: 'm' },
    });

    await adapter.embed({ model: 'm', input: ['a'], dimensions: 256, timeoutMs: 1_000 });

    expect(calls[0]?.[0]).toMatchObject({ dimensions: 256 });
  });

  it('reports zero usage for a transcription, because it is billed per second', async () => {
    const { adapter, calls } = adapterWith({ transcribe: { text: 'spoken words' } });

    expect(
      await adapter.transcribe({
        model: 'whisper',
        audio: Buffer.from('AUDIO'),
        mimeType: 'audio/mpeg',
        timeoutMs: 1_000,
      }),
    ).toEqual({
      text: 'spoken words',
      usage: { inputTokens: 0, outputTokens: 0 },
      model: 'whisper',
    });
    expect(calls[0]?.[0]).not.toHaveProperty('language');
  });

  it('passes a language hint when one is given', async () => {
    const { adapter, calls } = adapterWith({ transcribe: { text: 'palavras' } });

    await adapter.transcribe({
      model: 'whisper',
      audio: Buffer.from('AUDIO'),
      mimeType: 'audio/mpeg',
      language: 'pt',
      timeoutMs: 1_000,
    });

    expect(calls[0]?.[0]).toMatchObject({ language: 'pt' });
  });

  it.each([
    ['audio/mpeg', 'mp3'],
    ['audio/wav', 'wav'],
    ['audio/x-wav', 'wav'],
    ['audio/webm', 'webm'],
    ['audio/mp4', 'm4a'],
    ['audio/m4a', 'm4a'],
    ['audio/ogg', 'ogg'],
    // The API infers from the bytes when the extension is unhelpful, and a wrong
    // guess is a clear vendor error rather than a silently wrong transcript.
    ['audio/flac', 'mp3'],
  ])('names a %s upload with a .%s extension', async (mimeType, extension) => {
    const { adapter, calls } = adapterWith({ transcribe: { text: '' } });

    await adapter.transcribe({
      model: 'whisper',
      audio: Buffer.from('AUDIO'),
      mimeType,
      timeoutMs: 1_000,
    });

    const sent = calls[0]?.[0] as { file: { name: string } } | undefined;
    expect(sent?.file.name).toBe(`audio.${extension}`);
  });

  it('reads speech bytes off the web Response, not the object', async () => {
    // A build that returned the response would typecheck and hand every caller
    // something unusable.
    const { adapter, calls } = adapterWith({
      speak: { arrayBuffer: async () => new TextEncoder().encode('ID3AUDIO') },
    });

    const spoken = await adapter.speak({
      model: 'tts',
      text: 'hello',
      voice: 'alloy',
      timeoutMs: 1_000,
    });

    expect(spoken.audio.toString('utf8')).toBe('ID3AUDIO');
    expect(spoken.mimeType).toBe('audio/mpeg');
    expect(spoken.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
    expect(calls[0]?.[0]).toMatchObject({ response_format: 'mp3', voice: 'alloy' });
  });

  it('keeps the status from a vendor error and nothing else', async () => {
    const adapter = withClient(new OpenAiAdapter(env('sk-live')), {
      chat: {
        completions: {
          create: async () => {
            // `new Headers()`, not `{}`: the constructor calls `headers.get`,
            // so a plain object throws *inside* it and the adapter would then
            // see a `TypeError` rather than the vendor error under test.
            throw new OpenAiApiError(
              429,
              { error: { message: 'Rate limit reached for gpt-5 in org-123' } },
              'Rate limit reached',
              new Headers(),
            );
          },
        },
      },
    });

    await expect(adapter.chat(CHAT)).rejects.toMatchObject({
      name: 'AiProviderError',
      provider: 'openai',
      operation: 'chat.completions.create',
      status: 429,
      message: 'The AI provider could not be reached.',
    });
  });

  it('answers a null status for an error that is not the vendor’s', async () => {
    const adapter = withClient(new OpenAiAdapter(env('sk-live')), {
      chat: {
        completions: {
          create: async () => {
            throw new Error('ECONNRESET');
          },
        },
      },
    });

    await expect(adapter.chat(CHAT)).rejects.toMatchObject({ status: null });
  });
});

/*
 * ---------------------------------------------------------------------------
 * Anthropic
 * ---------------------------------------------------------------------------
 */

const message = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  content: [{ type: 'text', text: 'Hi' }],
  usage: { input_tokens: 7, output_tokens: 2 },
  model: 'claude-served',
  ...over,
});

describe('the Anthropic adapter', () => {
  const adapterWith = (result: unknown): { adapter: AnthropicAdapter; calls: unknown[][] } => {
    const calls: unknown[][] = [];
    const client = {
      messages: {
        create: async (...args: unknown[]) => {
          calls.push(args);
          if (typeof result === 'function') return (result as () => unknown)();
          return result;
        },
      },
    };
    return { adapter: withClient(new AnthropicAdapter(env('sk-ant')), client), calls };
  };

  it('sends max_tokens and puts system at the top level', async () => {
    const { adapter, calls } = adapterWith(message());

    await adapter.chat({ ...CHAT, system: 'Be brief.' });

    const sent = calls[0]?.[0] as Record<string, unknown>;
    expect(sent['max_tokens']).toBe(256);
    // Top-level, not a message role — the API has no `system` role.
    expect(sent['system']).toBe('Be brief.');
    expect(sent['messages']).toEqual([{ role: 'user', content: 'Hello' }]);
    expect(calls[0]?.[1]).toEqual({ timeout: 5_000 });
  });

  it('omits system, temperature, top_p and an empty stop list', async () => {
    const { adapter, calls } = adapterWith(message());

    await adapter.chat({ ...CHAT, stopSequences: [] });

    const sent = calls[0]?.[0] as Record<string, unknown>;
    for (const key of ['system', 'temperature', 'top_p', 'stop_sequences']) {
      expect(sent, key).not.toHaveProperty(key);
    }
  });

  it('sends stop_sequences under its own name', async () => {
    const { adapter, calls } = adapterWith(message());

    await adapter.chat({ ...CHAT, temperature: 0.1, topP: 0.5, stopSequences: ['END'] });

    expect(calls[0]?.[0]).toMatchObject({
      temperature: 0.1,
      top_p: 0.5,
      stop_sequences: ['END'],
    });
  });

  it('joins only the text blocks, because content is blocks and not a string', async () => {
    // A build that read `.content` as a string would produce "[object Object]".
    const { adapter } = adapterWith(
      message({
        content: [
          { type: 'text', text: 'one ' },
          { type: 'thinking', thinking: 'hidden' },
          { type: 'text', text: 'two' },
        ],
      }),
    );

    expect(await adapter.chat(CHAT)).toEqual({
      text: 'one two',
      usage: { inputTokens: 7, outputTokens: 2 },
      model: 'claude-served',
    });
  });

  it('answers an empty string for a message with no text block', async () => {
    const { adapter } = adapterWith(message({ content: [{ type: 'tool_use', id: 't' }] }));

    expect((await adapter.chat(CHAT)).text).toBe('');
  });

  it('folds supported images into the last user turn as base64 blocks', async () => {
    const { adapter, calls } = adapterWith(message());

    await adapter.chat({
      ...CHAT,
      messages: [
        { role: 'user', content: 'first' },
        { role: 'user', content: 'look' },
      ],
      images: [{ data: Buffer.from('JPEG'), mimeType: 'image/jpeg' }],
    });

    const messages = (calls[0]?.[0] as { messages: Record<string, unknown>[] } | undefined)
      ?.messages;
    expect(messages?.[0]).toEqual({ role: 'user', content: 'first' });
    expect(messages?.[1]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'look' },
        {
          type: 'image',
          source: {
            type: 'base64',
            media_type: 'image/jpeg',
            data: Buffer.from('JPEG').toString('base64'),
          },
        },
      ],
    });
  });

  it('drops an unsupported media type rather than failing the whole request', async () => {
    // The API rejects the request for one bad block, so a call carrying four
    // screenshots and one TIFF would fail entirely.
    const { adapter, calls } = adapterWith(message());

    await adapter.chat({
      ...CHAT,
      images: [
        { data: Buffer.from('TIFF'), mimeType: 'image/tiff' },
        { data: Buffer.from('PNG'), mimeType: 'image/png' },
      ],
    });

    const sent = calls[0]?.[0] as { messages: { content: unknown[] }[] } | undefined;
    const content = sent?.messages[0]?.content;
    expect(content).toHaveLength(2);
    expect(content?.[1]).toMatchObject({ source: { media_type: 'image/png' } });
  });

  it('leaves the turn plain when every image was dropped', async () => {
    const { adapter, calls } = adapterWith(message());

    await adapter.chat({
      ...CHAT,
      images: [{ data: Buffer.from('TIFF'), mimeType: 'image/tiff' }],
    });

    expect((calls[0]?.[0] as { messages: unknown[] } | undefined)?.messages).toEqual([
      { role: 'user', content: 'Hello' },
    ]);
  });

  it('keeps the status and hides the vendor message', async () => {
    const { adapter } = adapterWith(() => {
      throw new AnthropicApiError(
        401,
        { error: { message: 'invalid x-api-key' } },
        'bad key',
        new Headers(),
      );
    });

    await expect(adapter.chat(CHAT)).rejects.toMatchObject({
      provider: 'anthropic',
      operation: 'messages.create',
      status: 401,
      message: 'The AI provider could not be reached.',
    });
  });

  it('answers a null status for a non-vendor failure', async () => {
    const { adapter } = adapterWith(() => {
      throw 'a string';
    });

    await expect(adapter.chat(CHAT)).rejects.toMatchObject({ status: null });
  });
});

/*
 * ---------------------------------------------------------------------------
 * Google
 * ---------------------------------------------------------------------------
 */

const response = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  text: 'Olá',
  usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1 },
  ...over,
});

describe('the Google adapter', () => {
  const adapterWith = (
    models: Record<string, unknown>,
  ): { adapter: GoogleAdapter; calls: unknown[][] } => {
    const calls: unknown[][] = [];
    const wrap =
      (result: unknown) =>
      async (...args: unknown[]) => {
        calls.push(args);
        if (typeof result === 'function') return (result as () => unknown)();
        return result;
      };

    const client = {
      models: {
        generateContent: wrap(models['generateContent']),
        embedContent: wrap(models['embedContent']),
      },
    };
    return { adapter: withClient(new GoogleAdapter(env('AIza')), client), calls };
  };

  it('names the assistant role `model`, not `assistant`', async () => {
    const { adapter, calls } = adapterWith({ generateContent: response() });

    await adapter.chat({
      ...CHAT,
      messages: [
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'reply' },
      ],
    });

    expect((calls[0]?.[0] as { contents: unknown[] } | undefined)?.contents).toEqual([
      { role: 'user', parts: [{ text: 'first' }] },
      { role: 'model', parts: [{ text: 'reply' }] },
    ]);
  });

  it('carries the timeout as an AbortSignal, which is the only way the SDK takes one', async () => {
    const { adapter, calls } = adapterWith({ generateContent: response() });

    await adapter.chat(CHAT);

    const config = (calls[0]?.[0] as { config: Record<string, unknown> } | undefined)?.config;
    expect(config?.['abortSignal']).toBeInstanceOf(AbortSignal);
    expect(config?.['maxOutputTokens']).toBe(256);
    for (const key of ['systemInstruction', 'temperature', 'topP', 'stopSequences']) {
      expect(config, key).not.toHaveProperty(key);
    }
  });

  it('sends systemInstruction, temperature, topP and stopSequences when given', async () => {
    const { adapter, calls } = adapterWith({ generateContent: response() });

    await adapter.chat({
      ...CHAT,
      system: 'Be brief.',
      temperature: 0.3,
      topP: 0.8,
      stopSequences: ['STOP'],
    });

    expect((calls[0]?.[0] as { config: unknown } | undefined)?.config).toMatchObject({
      systemInstruction: 'Be brief.',
      temperature: 0.3,
      topP: 0.8,
      stopSequences: ['STOP'],
    });
  });

  it('reads `text` as a getter and defaults it, and defaults absent usage', async () => {
    // `response.text` is a getter returning `string | undefined`; destructuring
    // loses it.
    const { adapter } = adapterWith({
      generateContent: response({ text: undefined, usageMetadata: undefined }),
    });

    expect(await adapter.chat(CHAT)).toEqual({
      text: '',
      usage: { inputTokens: 0, outputTokens: 0 },
      model: 'a-model',
    });
  });

  it('reports the model it asked for, because the response does not name one', async () => {
    const { adapter } = adapterWith({ generateContent: response() });

    expect((await adapter.chat(CHAT)).model).toBe('a-model');
  });

  it('folds images into the last user turn as inlineData', async () => {
    const { adapter, calls } = adapterWith({ generateContent: response() });

    await adapter.chat({
      ...CHAT,
      images: [{ data: Buffer.from('WEBP'), mimeType: 'image/webp' }],
    });

    expect((calls[0]?.[0] as { contents: unknown[] } | undefined)?.contents).toEqual([
      {
        role: 'user',
        parts: [
          { text: 'Hello' },
          {
            inlineData: {
              mimeType: 'image/webp',
              data: Buffer.from('WEBP').toString('base64'),
            },
          },
        ],
      },
    ]);
  });

  it('embeds a list even for one input, and handles a missing vector', async () => {
    const { adapter, calls } = adapterWith({
      embedContent: { embeddings: [{ values: [0.1, 0.2] }, {}] },
    });

    expect(
      await adapter.embed({ model: 'text-embed', input: ['a', 'b'], timeoutMs: 1_000 }),
    ).toEqual({
      // Two levels of optionality: a missing vector would otherwise become
      // `undefined` inside a float array.
      vectors: [[0.1, 0.2], []],
      usage: { inputTokens: 0, outputTokens: 0 },
      model: 'text-embed',
    });
    expect(calls[0]?.[0]).toMatchObject({ contents: ['a', 'b'] });
  });

  it('passes outputDimensionality when a dimensionality is asked for', async () => {
    const { adapter, calls } = adapterWith({
      embedContent: { embeddings: [{ values: [0.1] }] },
    });

    await adapter.embed({ model: 'm', input: ['a'], dimensions: 512, timeoutMs: 1_000 });

    expect((calls[0]?.[0] as { config: unknown } | undefined)?.config).toMatchObject({
      outputDimensionality: 512,
    });
  });

  it('refuses a short answer rather than padding it', async () => {
    // Positional matching is how P83 pairs vectors with its inputs.
    const { adapter } = adapterWith({ embedContent: { embeddings: [{ values: [0.1] }] } });

    await expect(
      adapter.embed({ model: 'm', input: ['a', 'b', 'c'], timeoutMs: 1_000 }),
    ).rejects.toThrow(/Asked for 3 embeddings and received 1/);
  });

  it('treats a missing embeddings array as zero received', async () => {
    const { adapter } = adapterWith({ embedContent: {} });

    await expect(
      adapter.embed({ model: 'm', input: ['a'], timeoutMs: 1_000 }),
    ).rejects.toBeInstanceOf(AiProviderError);
  });

  it('reduces any other failure to a provider error with no status', async () => {
    // The SDK is not an `APIError` subclass, so there is no status to keep.
    const { adapter } = adapterWith({
      generateContent: () => {
        throw new Error('403 from generativelanguage.googleapis.com');
      },
    });

    await expect(adapter.chat(CHAT)).rejects.toMatchObject({
      provider: 'google',
      operation: 'models.generateContent',
      message: 'The AI provider could not be reached.',
    });
  });

  it('passes its own errors through untranslated', async () => {
    const own = new AiProviderError('google', 'models.embedContent', 'already translated');
    const { adapter } = adapterWith({
      generateContent: () => {
        throw own;
      },
    });

    await expect(adapter.chat(CHAT)).rejects.toBe(own);
  });
});
