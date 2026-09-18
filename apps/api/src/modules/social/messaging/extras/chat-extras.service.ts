/**
 * Chat extras — GIFs, voice notes and the Question Game (`SOC-2`; feature map
 * §19 "Chat extras: GIFs, voice notes, Question Game (catalog + custom),
 * verification request, media"; P71 · TASK-071, ADR-079).
 *
 * `MessageService.send` hands this the `extra` a client named and gets back
 * what to write: a kind, a payload and the text Review Before You Send must
 * read. Everything a client names is an id or a key, and everything a
 * recipient will render is resolved **here**, by the server:
 *
 * - **GIF** — re-resolved by id through the configured provider at the
 *   configured rating (`messaging.gif_provider`, `messaging.gif_rating`), so
 *   the URL in the bubble is one the provider answered, never one a client
 *   typed. Behind `chat_gifs`.
 * - **Voice** — the media id must be an `audio` item hanging off *this*
 *   conversation (`MEDIA_LOOKUP`), which the upload route already authorised
 *   through `MediaOwnerRegistry`. It may still be transcoding: the message
 *   carries the id and a player asks `GET /media/:id` for the file. Behind
 *   `voice_notes`.
 * - **Question** — a `question_game` catalogue key, whose label is frozen
 *   into the payload in the sender's locale (an administrator editing the
 *   catalogue later must not rewrite a question already asked), or the
 *   sender's own text up to `messaging.question_max_length` — which is the
 *   one extra Review Before You Send reads. Behind `question_game`.
 *
 * A `verification_request` is not here: it is never a client's to send
 * (see `MatchChatsService.postVerificationRequest`).
 */

import { Inject, Injectable } from '@nestjs/common';
import type {
  FlagContext,
  FlagKey,
  Gif,
  GifProvider,
  GifSearchResult,
  MessageKind,
  MessagePayload,
  SendMessageExtra,
} from '@jeiger/contracts';

import { MEDIA_LOOKUP, type MediaLookupPort } from '../../../content/media/media-lookup.port.js';
import { ConfigStore } from '../../../config/config-store.service.js';
import { FlagsService } from '../../../flags/flags.service.js';
import { CatalogService } from '../../../taxonomy/catalogs/catalog.service.js';
import type { SocialContext } from '../../friends/friend.service.js';
import { GiphyAdapter, GifUnavailableError, type GifAdapter } from './gif-provider.js';

export type ChatExtraRefusal =
  'off' | 'unavailable' | 'no_such_gif' | 'no_such_question' | 'bad_voice_note' | 'too_long';

export class ChatExtraRejectedError extends Error {
  constructor(
    readonly reason: ChatExtraRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'ChatExtraRejectedError';
  }
}

/** What an extra becomes. */
export interface ResolvedExtra {
  readonly kind: MessageKind;
  readonly payload: MessagePayload;
  /** The text Review Before You Send reads — only a custom question has any. */
  readonly reviewText: string | null;
  /** The body stored beside the payload: a question's wording, so a preview reads. */
  readonly body: string;
}

export interface ExtrasContext extends SocialContext {
  readonly flags: FlagContext;
  /** The caller's language for a catalogue question; the platform default when absent. */
  readonly locale?: string | undefined;
}

const FLAG_OF: Readonly<Record<SendMessageExtra['type'], FlagKey>> = {
  gif: 'chat_gifs',
  voice: 'voice_notes',
  question: 'question_game',
};

@Injectable()
export class ChatExtrasService {
  private readonly adapters: ReadonlyMap<string, GifAdapter>;

  constructor(
    giphy: GiphyAdapter,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly catalogs: CatalogService,
    @Inject(MEDIA_LOOKUP) private readonly media: MediaLookupPort,
  ) {
    this.adapters = new Map([[giphy.name, giphy]]);
  }

  async resolve(
    conversationId: string,
    extra: SendMessageExtra,
    context: ExtrasContext,
  ): Promise<ResolvedExtra> {
    await this.requireOn(FLAG_OF[extra.type], context.flags);
    switch (extra.type) {
      case 'gif': {
        const gif = await this.gifById(extra.gifId, context);
        return { kind: 'gif', payload: { type: 'gif', gif }, reviewText: null, body: '' };
      }
      case 'voice': {
        const audio = new Set(
          await this.media.mediaIdsFor('conversation', conversationId, 'audio'),
        );
        if (!audio.has(extra.mediaId)) {
          throw new ChatExtraRejectedError(
            'bad_voice_note',
            'That voice note does not belong to this conversation.',
          );
        }
        return {
          kind: 'voice',
          payload: { type: 'voice', mediaId: extra.mediaId },
          reviewText: null,
          body: '',
        };
      }
      case 'question':
        return this.question(extra, context);
    }
  }

  /** `GET /chat-extras/gifs?q=` — behind `chat_gifs`. */
  async searchGifs(query: string, context: ExtrasContext): Promise<GifSearchResult> {
    await this.requireOn('chat_gifs', context.flags);
    const { adapter, provider } = await this.adapter();
    const [rating, limit] = await Promise.all([
      this.config.get('messaging.gif_rating', context.config),
      this.config.get('messaging.gif_search_limit'),
    ]);
    try {
      const items = await adapter.search(query, limit, {
        rating,
        ...(context.locale === undefined ? {} : { lang: context.locale.slice(0, 2) }),
      });
      return { items, provider };
    } catch (error) {
      throw unavailableFrom(error);
    }
  }

  /** `GET /chat-extras/questions` — the active catalogue, in the caller's locale. */
  async questions(context: ExtrasContext): Promise<{ key: string; text: string }[]> {
    await this.requireOn('question_game', context.flags);
    const items = await this.catalogs.items('question_game', context.locale);
    return items.map((item) => ({ key: item.key, text: item.label }));
  }

  /* ---------------------------------------------------------------- private */

  private async gifById(id: string, context: ExtrasContext): Promise<Gif> {
    const { adapter } = await this.adapter();
    const rating = await this.config.get('messaging.gif_rating', context.config);
    let gif: Gif | null;
    try {
      gif = await adapter.byId(id, { rating });
    } catch (error) {
      throw unavailableFrom(error);
    }
    if (gif === null) {
      throw new ChatExtraRejectedError('no_such_gif', 'That GIF is not available.');
    }
    return gif;
  }

  private async question(
    extra: Extract<SendMessageExtra, { type: 'question' }>,
    context: ExtrasContext,
  ): Promise<ResolvedExtra> {
    if (extra.key !== undefined) {
      const items = await this.catalogs.items('question_game', context.locale);
      const item = items.find((candidate) => candidate.key === extra.key);
      if (item === undefined) {
        throw new ChatExtraRejectedError('no_such_question', 'That question is not available.');
      }
      return {
        kind: 'question',
        payload: { type: 'question', source: 'catalog', key: item.key, text: item.label },
        // Administrator copy, reviewed when it was written — not the sender's words.
        reviewText: null,
        body: item.label,
      };
    }

    const text = (extra.text ?? '').trim();
    const max = await this.config.get('messaging.question_max_length');
    if ([...text].length > max) {
      throw new ChatExtraRejectedError(
        'too_long',
        `A question may be at most ${String(max)} characters.`,
      );
    }
    return {
      kind: 'question',
      payload: { type: 'question', source: 'custom', key: null, text },
      reviewText: text,
      body: text,
    };
  }

  private async adapter(): Promise<{ adapter: GifAdapter; provider: GifProvider }> {
    const provider = await this.config.get('messaging.gif_provider');
    const adapter = provider === 'none' ? undefined : this.adapters.get(provider);
    if (adapter === undefined || !adapter.configured()) {
      throw new ChatExtraRejectedError('unavailable', 'GIFs are not available right now.');
    }
    return { adapter, provider };
  }

  private async requireOn(flag: FlagKey, context: FlagContext): Promise<void> {
    if (!(await this.flags.isOn(flag, context))) {
      throw new ChatExtraRejectedError('off', 'That is not available to you.');
    }
  }
}

function unavailableFrom(error: unknown): ChatExtraRejectedError {
  if (error instanceof ChatExtraRejectedError) return error;
  if (error instanceof GifUnavailableError) {
    return new ChatExtraRejectedError('unavailable', 'GIFs are not available right now.');
  }
  throw error;
}
