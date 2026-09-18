'use client';

/**
 * Like, pass, SuperSwipe and Note for one person (P72 · `DATE-1`, `DATE-3`, `DATE-5`).
 *
 * Buttons, not gestures: a swipe is a like or a pass, and both are ordinary
 * submit buttons a keyboard, a screen reader and Playwright all press the same
 * way. (The phone's gesture deck is TASK-073's.)
 *
 * ## What the client decides: nothing
 *
 * Whether a like may be sent (the daily quota), whether a SuperSwipe or a Note
 * has a credit behind it, whether the pair is already swiped — all the API's,
 * under its locks. The credits shown are `GET /me/wallet`'s figure at render, as
 * a courtesy; a button with none left is disabled only because the wallet
 * already said so, and a refusal is shown as the API worded it.
 */

import { useActionState, useId } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import { DATING_NOTE_HARD_MAX } from '@jeiger/contracts';

import { sendNote, superSwipe, swipe } from '@/actions/dating.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField } from '@/components/forms/form-parts';
import { useDatingOutcome } from '@/components/dating/dating-outcome';

export interface Credits {
  /** Spendable now; `Infinity` under an unlimited grant; `null` when the wallet did not answer. */
  readonly superswipe: number | null;
  readonly note: number | null;
}

export interface PersonActionsProps {
  readonly userId: string;
  readonly name: string;
  readonly csrf: string;
  readonly credits: Credits;
  /** "Not for me" on Discover, "Pass" in the deck. */
  readonly passLabel?: 'pass' | 'notForMe';
  /** Liked You's like-back is always a match, so it says so. */
  readonly likeLabel?: 'like' | 'likeBack';
  /** Liked You offers only the like and the pass: its people already liked the viewer. */
  readonly signals?: boolean;
}

type Outcome = ActionResult<{ mutual: boolean; recorded: boolean }> | undefined;

export function PersonActions({
  userId,
  name,
  csrf,
  credits,
  passLabel = 'pass',
  likeLabel = 'like',
  signals = true,
}: PersonActionsProps): React.JSX.Element {
  const t = useTranslations('dating.actions');
  const publish = useDatingOutcome();
  const baseId = useId();

  const report = (result: NonNullable<Outcome>, done: 'liked' | 'passed'): void => {
    if (result.ok) {
      publish(result.data.mutual ? { kind: 'match', name } : { kind: done, name });
    } else if (result.code === 'quota') {
      publish({ kind: 'quota', message: result.message, resetsAt: result.details?.['resetsAt'] });
    } else {
      publish({ kind: 'error', message: result.message });
    }
  };

  const [, swipeAction, swiping] = useActionState(async (_previous: Outcome, form: FormData) => {
    const result = await swipe(undefined, form);
    report(result, form.get('action') === 'pass' ? 'passed' : 'liked');
    return result;
  }, undefined);

  const [, superAction, supering] = useActionState(async (_previous: Outcome, form: FormData) => {
    const result = await superSwipe(undefined, form);
    report(result, 'liked');
    return result;
  }, undefined);

  const [noteResult, noteAction, noting] = useActionState(
    async (_previous: Outcome, form: FormData) => {
      const result = await sendNote(undefined, form);
      report(result, 'liked');
      return result;
    },
    undefined,
  );

  const pending = swiping || supering || noting;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <form action={swipeAction}>
          <CsrfField token={csrf} />
          <input type="hidden" name="targetId" value={userId} />
          <input type="hidden" name="action" value="pass" />
          <Button type="submit" variant="secondary" disabled={pending}>
            {t(passLabel, { name })}
          </Button>
        </form>
        <form action={swipeAction}>
          <CsrfField token={csrf} />
          <input type="hidden" name="targetId" value={userId} />
          <input type="hidden" name="action" value="like" />
          <Button type="submit" variant="uv" disabled={pending}>
            {t(likeLabel, { name })}
          </Button>
        </form>
        {signals ? (
          <form action={superAction}>
            <CsrfField token={csrf} />
            <input type="hidden" name="targetId" value={userId} />
            <Button
              type="submit"
              variant="outline"
              disabled={pending || credits.superswipe === 0}
              aria-describedby={`${baseId}-super`}
            >
              {t('superswipe', { name })}
            </Button>
            <span id={`${baseId}-super`} className="sr-only">
              {creditsText(t, credits.superswipe)}
            </span>
          </form>
        ) : null}
      </div>

      {signals ? (
        <details className="rounded-md border border-border p-3">
          <summary className="cursor-pointer text-sm">
            {t('noteSummary', { name })} · {creditsText(t, credits.note)}
          </summary>
          <form action={noteAction} className="mt-2 flex flex-col gap-2">
            <CsrfField token={csrf} />
            <input type="hidden" name="targetId" value={userId} />
            <label htmlFor={`${baseId}-note`} className="text-sm">
              {t('noteLabel')}
            </label>
            <textarea
              id={`${baseId}-note`}
              name="text"
              required
              maxLength={DATING_NOTE_HARD_MAX}
              rows={3}
              className="rounded-input border border-border bg-surface-sunken p-2 text-sm"
            />
            {noteResult?.ok === false ? (
              <p role="alert" className="text-sm">
                {noteResult.message}
              </p>
            ) : null}
            <Button type="submit" disabled={pending || credits.note === 0} className="self-start">
              {t('noteSend')}
            </Button>
          </form>
        </details>
      ) : null}
    </div>
  );
}

function creditsText(
  t: (key: string, values?: Record<string, number>) => string,
  value: number | null,
): string {
  if (value === null) return t('creditsUnknown');
  if (value === Number.POSITIVE_INFINITY) return t('creditsUnlimited');
  return t('credits', { count: value });
}
