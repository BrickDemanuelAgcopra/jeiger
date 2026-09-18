'use client';

/**
 * What a chat extra looks like inside its bubble (P72 · `SOC-2`, P71's payloads).
 *
 * Everything drawn comes from `message.payload`, which the **server** built
 * from ids and keys: a GIF's URLs were resolved from the provider's id at the
 * configured rating, a question's wording was frozen from the catalogue, and a
 * voice note is a media id whose audio only a participant can fetch. A client
 * never builds any of those.
 *
 * - **GIF** — the animated URL, or `stillUrl` under `prefers-reduced-motion`
 *   (the still is what the provider serves for exactly that). GIPHY's
 *   attribution rides with every GIF, as its terms ask.
 * - **Voice** — fetched on demand through `/api/media/:id`, because the signed
 *   URL is short-lived; "processing" while `api-worker` has not transcoded it.
 * - **Question** — the question as asked. Answers are ordinary messages (q424).
 * - **Verification request** — the platform's line on the asker's behalf, with
 *   the way to act on it.
 */

import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import { MediaViewSchema, VERIFICATION_DEEP_LINK, type MessagePayload } from '@jeiger/contracts';

import { useReducedMotion } from '@/lib/client/use-reduced-motion';

export function ExtraContent({
  payload,
  mine,
}: {
  readonly payload: MessagePayload;
  readonly mine: boolean;
}): React.JSX.Element {
  const t = useTranslations('messages.extras');
  const reduced = useReducedMotion();

  switch (payload.type) {
    case 'gif': {
      const src = reduced && payload.gif.stillUrl !== null ? payload.gif.stillUrl : payload.gif.url;
      return (
        <figure className="flex flex-col gap-1" data-testid="gif-bubble">
          <img
            src={src}
            alt={payload.gif.title.length > 0 ? payload.gif.title : t('gifAlt')}
            width={payload.gif.width}
            height={payload.gif.height}
            className="h-auto max-w-full rounded-lg"
            loading="lazy"
          />
          <figcaption className="type-caption opacity-80">{t('poweredByGiphy')}</figcaption>
        </figure>
      );
    }
    case 'voice':
      return <VoiceNote mediaId={payload.mediaId} />;
    case 'question':
      return (
        <div className="flex flex-col gap-1" data-testid="question-bubble">
          <span className="type-caption font-semibold">{t('questionLabel')}</span>
          <span className="type-body-sm">{payload.text}</span>
        </div>
      );
    case 'verification_request':
      return (
        <div className="flex flex-col gap-1" data-testid="verification-request">
          <span className="type-body-sm">
            {mine ? t('verificationAsked') : t('verificationRequest')}
          </span>
          {mine ? null : (
            <Link
              href={VERIFICATION_DEEP_LINK}
              className="type-caption underline underline-offset-2"
            >
              {t('verifyNow')}
            </Link>
          )}
        </div>
      );
  }
}

type VoiceState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'processing' }
  | { readonly kind: 'ready'; readonly url: string }
  | { readonly kind: 'failed' };

function VoiceNote({ mediaId }: { readonly mediaId: string }): React.JSX.Element {
  const t = useTranslations('messages.extras');
  const [state, setState] = useState<VoiceState>({ kind: 'idle' });

  const load = async (): Promise<void> => {
    setState({ kind: 'loading' });
    try {
      const response = await fetch(`/api/media/${encodeURIComponent(mediaId)}`);
      if (!response.ok) {
        setState({ kind: 'failed' });
        return;
      }
      const media = MediaViewSchema.parse(await response.json());
      const audio = media.variants.audio;
      const url = audio?.signedUrl ?? audio?.url;
      setState(
        media.status === 'rejected'
          ? { kind: 'failed' }
          : url === undefined
            ? { kind: 'processing' }
            : { kind: 'ready', url },
      );
    } catch {
      setState({ kind: 'failed' });
    }
  };

  if (state.kind === 'ready') {
    return (
      // A voice note has no transcript to caption with (PRD §12 q421).
      // oxlint-disable-next-line jsx-a11y/media-has-caption
      <audio controls src={state.url} autoPlay className="max-w-full" data-testid="voice-player" />
    );
  }

  return (
    <div className="flex flex-col gap-1" data-testid="voice-bubble">
      <Button
        type="button"
        size="sm"
        variant="secondary"
        onClick={() => void load()}
        disabled={state.kind === 'loading'}
      >
        {state.kind === 'processing' ? t('voiceRetry') : t('voicePlay')}
      </Button>
      {state.kind === 'processing' ? (
        <span className="type-caption">{t('voiceProcessing')}</span>
      ) : state.kind === 'failed' ? (
        <span className="type-caption">{t('voiceFailed')}</span>
      ) : null}
    </div>
  );
}
