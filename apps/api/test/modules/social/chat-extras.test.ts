/**
 * Chat extras (`SOC-2`; feature map §19; P71 · TASK-071; ADR-079): the
 * resolver `MessageService.send` asks, and the GIPHY adapter behind it.
 *
 * What a client names is an id or a key and nothing else: a GIF is
 * re-resolved through the provider at the configured rating, a voice note
 * must be an `audio` item on *this* conversation, a catalogue question is
 * frozen in the sender's locale, and each extra is behind its own flag.
 */

import { describe, expect, it, vi } from 'vitest';

import type { EnvService } from '../../../src/env/env.service.js';
import {
  ChatExtraRejectedError,
  ChatExtrasService,
} from '../../../src/modules/social/messaging/extras/chat-extras.service.js';
import {
  GiphyAdapter,
  ratingWithin,
  toGif,
  type GifFetch,
} from '../../../src/modules/social/messaging/extras/gif-provider.js';
import { FakeConfig } from '../identity/support/fakes.js';

const CONVERSATION = '22222222-3333-4444-8555-666666666666';
const VOICE = '33333333-4444-4555-8666-777777777777';
const PHOTO = '44444444-5555-4666-8777-888888888888';

function giphyItem(id: string, rating = 'g') {
  return {
    id,
    title: `gif ${id}`,
    rating,
    images: {
      fixed_height: {
        url: `https://media.giphy.com/media/${id}/200.gif`,
        webp: `https://media.giphy.com/media/${id}/200.webp`,
        mp4: `https://media.giphy.com/media/${id}/200.mp4`,
        width: '267',
        height: '200',
      },
      fixed_height_still: { url: `https://media.giphy.com/media/${id}/200_s.gif` },
    },
    extra_vendor_field: { ignored: true },
  };
}

function env(key?: string): EnvService {
  return { optional: () => key } as unknown as EnvService;
}

function fetchAnswering(body: unknown, status = 200) {
  const urls: string[] = [];
  const fetcher: GifFetch = async (url) => {
    urls.push(url);
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { fetcher, urls };
}

describe('GIPHY adapter', () => {
  it('is unconfigured without GIPHY_API_KEY, and says so rather than calling out', async () => {
    const { fetcher, urls } = fetchAnswering({ data: [] });
    const adapter = new GiphyAdapter(env(undefined), fetcher);
    expect(adapter.configured()).toBe(false);
    await expect(adapter.search('hi', 5, { rating: 'g' })).rejects.toThrow(/not configured/u);
    expect(urls).toHaveLength(0);
  });

  it('searches with the documented parameters and keeps only what a bubble needs', async () => {
    const { fetcher, urls } = fetchAnswering({ data: [giphyItem('abc'), { id: 'broken' }] });
    const adapter = new GiphyAdapter(env('k3y'), fetcher);
    const gifs = await adapter.search('hello there', 10, { rating: 'pg', lang: 'en' });

    const url = new URL(urls[0] ?? '');
    expect(url.origin + url.pathname).toBe('https://api.giphy.com/v1/gifs/search');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: 'hello there',
      limit: '10',
      rating: 'pg',
      lang: 'en',
      api_key: 'k3y',
    });
    expect(gifs).toEqual([
      {
        provider: 'giphy',
        id: 'abc',
        title: 'gif abc',
        url: 'https://media.giphy.com/media/abc/200.webp',
        mp4Url: 'https://media.giphy.com/media/abc/200.mp4',
        stillUrl: 'https://media.giphy.com/media/abc/200_s.gif',
        width: 267,
        height: 200,
      },
    ]);
  });

  it('resolves one GIF by id, and answers null for an unknown id or a different id', async () => {
    const ok = new GiphyAdapter(env('k'), fetchAnswering({ data: giphyItem('xyz') }).fetcher);
    expect((await ok.byId('xyz', { rating: 'g' }))?.id).toBe('xyz');
    expect(await ok.byId('other', { rating: 'g' })).toBeNull();

    const missing = new GiphyAdapter(env('k'), fetchAnswering({}, 404).fetcher);
    expect(await missing.byId('gone', { rating: 'g' })).toBeNull();
  });

  it('turns a provider error or an outage into "unavailable"', async () => {
    const down = new GiphyAdapter(env('k'), fetchAnswering({}, 500).fetcher);
    await expect(down.search('x', 1, { rating: 'g' })).rejects.toThrow(/refused/u);
    const unreachable = new GiphyAdapter(env('k'), async () => {
      throw new TypeError('fetch failed');
    });
    await expect(unreachable.search('x', 1, { rating: 'g' })).rejects.toThrow(/did not answer/u);
  });

  it('refuses a GIF above the rating ceiling or without an https rendition, whatever the provider sent', () => {
    expect(toGif(giphyItem('r1', 'r'), 'pg-13')).toBeNull();
    expect(toGif(giphyItem('ok', 'pg-13'), 'pg-13')?.id).toBe('ok');
    const plain = giphyItem('p');
    plain.images.fixed_height.webp = 'http://media.giphy.com/p.webp';
    plain.images.fixed_height.url = 'javascript:alert(1)';
    expect(toGif(plain, 'r')).toBeNull();
    expect(ratingWithin('PG', 'pg-13')).toBe(true);
    expect(ratingWithin('nc-17', 'r')).toBe(false);
  });
});

function extras(
  options: { flags?: Record<string, boolean>; provider?: 'none' | 'giphy'; key?: string } = {},
) {
  const { fetcher } = fetchAnswering({ data: giphyItem('abc') });
  const giphy = new GiphyAdapter(env(options.key ?? 'k'), fetcher);
  const config = new FakeConfig().set('messaging.gif_provider', options.provider ?? 'giphy');
  const flags = { isOn: vi.fn(async (key: string) => options.flags?.[key] ?? true) };
  const catalogs = {
    items: vi.fn(async (_catalog: string, locale?: string) => [
      {
        key: 'ideal_sunday',
        label: locale === 'de' ? 'Dein idealer Sonntag?' : 'Your ideal Sunday?',
      },
    ]),
  };
  const media = {
    mediaIdsFor: vi.fn(async (_type: string, _id: string, kind?: string) =>
      kind === 'audio' ? [VOICE] : [VOICE, PHOTO],
    ),
  };
  const service = new ChatExtrasService(
    giphy,
    config as never,
    flags as never,
    catalogs as never,
    media as never,
  );
  const context = { flags: {}, config: {}, entitlement: {} } as never;
  return { service, context, media, catalogs };
}

async function refusal(work: Promise<unknown>): Promise<string> {
  const error = await work.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(ChatExtraRejectedError);
  return (error as ChatExtraRejectedError).reason;
}

describe('ChatExtrasService.resolve', () => {
  it('re-resolves a GIF by id into the payload, with no text to review', async () => {
    const { service, context } = extras();
    const resolved = await service.resolve(CONVERSATION, { type: 'gif', gifId: 'abc' }, context);
    expect(resolved).toMatchObject({ kind: 'gif', reviewText: null, body: '' });
    expect(resolved.payload).toMatchObject({ type: 'gif', gif: { id: 'abc', provider: 'giphy' } });
  });

  it('answers unavailable with no provider selected or no key, and off when the flag is off', async () => {
    expect(
      await refusal(
        extras({ provider: 'none' }).service.resolve(CONVERSATION, { type: 'gif', gifId: 'a' }, {
          flags: {},
          config: {},
        } as never),
      ),
    ).toBe('unavailable');
    const noKey = extras({ key: '' });
    expect(
      await refusal(
        noKey.service.resolve(CONVERSATION, { type: 'gif', gifId: 'a' }, noKey.context),
      ),
    ).toBe('unavailable');
    const off = extras({ flags: { chat_gifs: false } });
    expect(
      await refusal(off.service.resolve(CONVERSATION, { type: 'gif', gifId: 'a' }, off.context)),
    ).toBe('off');
  });

  it('accepts a voice note only as an audio item on this conversation', async () => {
    const { service, context, media } = extras();
    const ok = await service.resolve(CONVERSATION, { type: 'voice', mediaId: VOICE }, context);
    expect(ok.payload).toEqual({ type: 'voice', mediaId: VOICE });
    expect(media.mediaIdsFor).toHaveBeenCalledWith('conversation', CONVERSATION, 'audio');
    // A photo on the same conversation is not a voice note.
    expect(
      await refusal(service.resolve(CONVERSATION, { type: 'voice', mediaId: PHOTO }, context)),
    ).toBe('bad_voice_note');
  });

  it('freezes a catalogue question in the requested locale and reviews only a custom one', async () => {
    const { service, context } = extras();
    const catalogue = await service.resolve(
      CONVERSATION,
      { type: 'question', key: 'ideal_sunday' },
      { ...(context as object), locale: 'de' } as never,
    );
    expect(catalogue).toMatchObject({
      kind: 'question',
      reviewText: null,
      payload: { source: 'catalog', key: 'ideal_sunday', text: 'Dein idealer Sonntag?' },
    });

    const custom = await service.resolve(
      CONVERSATION,
      { type: 'question', text: 'Cats?' },
      context,
    );
    expect(custom).toMatchObject({ reviewText: 'Cats?', payload: { source: 'custom', key: null } });

    expect(
      await refusal(service.resolve(CONVERSATION, { type: 'question', key: 'nope' }, context)),
    ).toBe('no_such_question');
    expect(
      await refusal(
        service.resolve(CONVERSATION, { type: 'question', text: 'x'.repeat(301) }, context),
      ),
    ).toBe('too_long');
  });
});
