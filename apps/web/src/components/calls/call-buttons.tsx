'use client';

/**
 * Call and Video in a thread (`SOC-3`, feature map §19 "Call"; TASK-104b).
 *
 * Drawn by the thread page only where it is worth pressing: a `direct` or
 * `match` thread of two people (`calls.conversation_kinds`' shipped kinds, q1055)
 * where `GET /calls/availability` says calling is open here — and Video only
 * where `calls.limits.video` allows it. Everything else (a block, the other
 * person not having written yet, a match's own rules, being in a call) is the
 * API's to decide at the press, and its refusal is worded beside the buttons
 * rather than guessed at beforehand.
 *
 * The press goes through `CallProvider` (context), which holds the call from
 * then on; outside a provider — calling closed in this place — nothing renders.
 */

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import type { CallMedia } from '@jeiger/contracts';
import { Button, Icon } from '@jeiger/ui';

import { useCalls } from '@/components/calls/call-provider';
import type { CallProblem } from '@/lib/calls-view';

export interface CallButtonsProps {
  readonly conversationId: string;
  /** The other person's name, for the buttons' labels and the call screen. */
  readonly counterpartName: string | null;
  readonly video: boolean;
}

export function CallButtons({
  conversationId,
  counterpartName,
  video,
}: CallButtonsProps): React.JSX.Element | null {
  const t = useTranslations('calls');
  const calls = useCalls();
  const [problem, setProblem] = useState<CallProblem | null>(null);
  const [pending, setPending] = useState(false);

  if (calls === null) return null;
  const name = counterpartName ?? t('someone');

  const press = async (media: CallMedia): Promise<void> => {
    setPending(true);
    try {
      setProblem(await calls.place(conversationId, media, counterpartName));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={pending || calls.inCall}
          aria-label={t('buttons.voiceLabel', { name })}
          onClick={() => void press('audio')}
        >
          <Icon name="phone" aria-hidden />
          {t('buttons.voice')}
        </Button>
        {video ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={pending || calls.inCall}
            aria-label={t('buttons.videoLabel', { name })}
            onClick={() => void press('video')}
          >
            <Icon name="video" aria-hidden />
            {t('buttons.video')}
          </Button>
        ) : null}
      </div>
      {problem === null ? null : (
        <p role="alert" className="text-sm text-danger">
          {t(`refusal.${problem}`)}
        </p>
      )}
    </div>
  );
}
