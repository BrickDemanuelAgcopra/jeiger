'use client';

/**
 * The deck's two controls that are not about one person (P72):
 * Backtrack (`DATE-1`) and Spotlight (`DATE-5`).
 *
 * **Backtrack** is drawn from `GET /me/dating/swipes`: the `can()` peek decides
 * whether it is a button or an upgrade prompt (the page renders the prompt), and
 * `undoable` decides whether there is anything to undo — the same answer
 * `backtrackDecision` gives the API, so a disabled button is never a guess.
 *
 * **Spotlight** spends one wallet credit for one window; a second while one is
 * running queues behind it (PRD §12 q395). `configured: false` means an
 * administrator has not set the window or the multiplier, and the API refuses
 * before a credit is spent (q390) — so the button is not offered at all.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { DatingSpotlightStatus } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { backtrack, startSpotlight } from '@/actions/dating.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField } from '@/components/forms/form-parts';
import { useDatingOutcome } from '@/components/dating/dating-outcome';

export function BacktrackButton({
  csrf,
  undoable,
}: {
  readonly csrf: string;
  /** Whether a pass can be undone right now. */
  readonly undoable: boolean;
}): React.JSX.Element {
  const t = useTranslations('dating.deck');
  const publish = useDatingOutcome();
  const [, action, pending] = useActionState(
    async (_previous: ActionResult<unknown> | undefined, form: FormData) => {
      const result = await backtrack(undefined, form);
      publish(result.ok ? { kind: 'backtracked' } : { kind: 'error', message: result.message });
      return result;
    },
    undefined,
  );

  return (
    <form action={action} className="flex flex-col gap-1">
      <CsrfField token={csrf} />
      <Button type="submit" variant="secondary" disabled={pending || !undoable}>
        {t('backtrack')}
      </Button>
      {undoable ? null : (
        <span className="type-caption text-foreground-subtle">{t('nothingToUndo')}</span>
      )}
    </form>
  );
}

export function SpotlightPanel({
  csrf,
  status,
  credits,
  now,
}: {
  readonly csrf: string;
  readonly status: DatingSpotlightStatus;
  /** Spotlight credits spendable now; `Infinity` unlimited; `null` unknown. */
  readonly credits: number | null;
  /** The server's instant, so the first paint agrees with the server's. */
  readonly now: string;
}): React.JSX.Element | null {
  const t = useTranslations('dating.spotlight');
  const [result, action, pending] = useActionState(startSpotlight, undefined);

  if (!status.configured) return null;

  const endsAt = result?.ok === true ? result.data.endsAt : status.endsAt;
  const running =
    (result?.ok === true || status.active) &&
    endsAt !== null &&
    Date.parse(endsAt) > Date.parse(now);

  return (
    <section
      aria-labelledby="spotlight-heading"
      className={glassPanel('flex flex-col gap-2 p-5 sm:p-6')}
    >
      <h2 id="spotlight-heading" className="type-h3">
        {t('heading')}
      </h2>
      <p className="type-body-sm text-foreground-muted">
        {running && endsAt !== null ? t('running', { until: new Date(endsAt) }) : t('idle')}
      </p>
      <form action={action} className="flex flex-wrap items-center gap-2">
        <CsrfField token={csrf} />
        <Button type="submit" variant="outline" disabled={pending || credits === 0}>
          {running ? t('queue') : t('start')}
        </Button>
        <span className="type-caption text-foreground-subtle">
          {credits === null
            ? t('creditsUnknown')
            : credits === Number.POSITIVE_INFINITY
              ? t('creditsUnlimited')
              : t('credits', { count: credits })}
        </span>
      </form>
      {result?.ok === false ? (
        <p role="alert" className="text-sm">
          {result.message}
        </p>
      ) : null}
    </section>
  );
}
