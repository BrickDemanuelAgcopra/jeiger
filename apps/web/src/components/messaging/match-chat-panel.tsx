'use client';

/**
 * The strip above a match chat (P72 · `DATE-4`, `DATE-6`, `VER-1`).
 *
 * A `match` conversation's rules are the dating module's (P67: `MATCH_CHATS` +
 * `ConversationRulesRegistry`), so the thread shows them from `GET
 * /me/dating/matches/:id` — the same decision the send route makes: who moves
 * first, the time left, the Opening-Move bypass, the other person's Away status.
 * It also carries the other person's **Opening Moves**, the prompts they chose
 * to be answered with, and the two acts that belong here: Suggest a Date and
 * "ask to verify".
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { DatingMatch } from '@jeiger/contracts';

import { askToVerify, suggestDate } from '@/actions/dating.actions';
import { Countdown } from '@/components/dating/match-card';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { firstMoveKey, timerRunning, type PersonCard } from '@/lib/dating-view';
import { glassPanel } from '@/lib/glass';

export function MatchChatPanel({
  match,
  person,
  awayLabel,
  csrf,
  now,
  suggestable,
}: {
  readonly match: DatingMatch;
  readonly person: PersonCard | null;
  readonly awayLabel: string | null;
  readonly csrf: string;
  readonly now: string;
  /** The `suggest_a_date` flag, resolved for this viewer. */
  readonly suggestable: boolean;
}): React.JSX.Element {
  const t = useTranslations('dating.matches');
  const name = person?.name ?? t('someone');
  const [suggestResult, suggestAction, suggesting] = useActionState(suggestDate, undefined);
  const [verifyResult, verifyAction, asking] = useActionState(askToVerify, undefined);
  const active = match.status === 'active';

  return (
    <section
      aria-label={t('panelLabel', { name })}
      className={glassPanel('flex flex-col gap-3 p-4')}
      data-testid="match-panel"
    >
      <p className="type-body-sm" data-testid="first-move">
        {t(`firstMove.${firstMoveKey(match)}`, { name })}
      </p>
      {timerRunning(match) ? <Countdown expiresAt={match.expiresAt} now={now} /> : null}

      {match.counterpartAway === null ? null : (
        <p className="type-caption text-foreground-muted">
          {awayLabel === null ? t('away', { name }) : t('awayStatus', { name, status: awayLabel })}
        </p>
      )}

      {person === null || person.openingMoves.length === 0 ? null : (
        <div className="flex flex-col gap-1">
          <h2 className="text-sm font-semibold">{t('openingMoves', { name })}</h2>
          <ul className="flex flex-col gap-1">
            {person.openingMoves.map((move) => (
              <li key={move.prompt} className="rounded-md bg-surface-muted p-2 text-sm">
                <span className="font-semibold">{move.prompt}</span> {move.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {active ? (
        <div className="flex flex-wrap gap-2">
          {suggestable ? (
            <form action={suggestAction}>
              <CsrfField token={csrf} />
              <input type="hidden" name="matchId" value={match.id} />
              <Button type="submit" variant="uv" size="sm" disabled={suggesting}>
                {t('suggestDate')}
              </Button>
            </form>
          ) : null}
          {person !== null && !person.verified ? (
            <form action={verifyAction}>
              <CsrfField token={csrf} />
              <input type="hidden" name="matchId" value={match.id} />
              <Button
                type="submit"
                variant="ghost"
                size="sm"
                disabled={asking || verifyResult?.ok === true}
              >
                {verifyResult?.ok === true ? t('verifyAsked') : t('askVerify')}
              </Button>
            </form>
          ) : null}
        </div>
      ) : null}
      <FormError result={suggestResult} />
      <FormError result={verifyResult} />
    </section>
  );
}
