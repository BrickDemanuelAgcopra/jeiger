'use client';

/**
 * One match and everything a person can do with it (P72 · `DATE-4`, `DATE-6`, `VER-1`).
 *
 * ## Every control is the API's answer, drawn
 *
 * `DatingMatch` carries who moves first, whether the chat is writable and why
 * not, and what an extend or a rematch *would* answer — the decision tables the
 * send route and the write routes apply under their locks. This component
 * chooses sentences and buttons from those fields and decides nothing: an
 * extend refused by the pipeline (`plan`…) is the upgrade notice, one refused by
 * the match's own table (`already_moved`) is simply not offered, and
 * `limit_reached` says so.
 *
 * ## The countdown is minutes, and not a live region
 *
 * It paints first from the server's `now` (so server and browser render the
 * same text) and then ticks every thirty seconds. Announcing every minute would
 * talk over whatever somebody is reading; the notices P60/P67 send are what
 * interrupts.
 */

import { useActionState, useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Avatar, Button } from '@jeiger/ui';
import type { DatingMatch } from '@jeiger/contracts';

import { askToVerify, extendMatch, rematch, suggestDate, unmatch } from '@/actions/dating.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { UpgradeNotice } from '@/components/dating/upgrade-notice';
import {
  firstMoveKey,
  isPipelineStep,
  minutesLeft,
  splitMinutes,
  timerRunning,
  type PersonCard,
} from '@/lib/dating-view';
import { glassPanel } from '@/lib/glass';

export interface MatchCardProps {
  readonly match: DatingMatch;
  /** The other person, or `null` when their profile would not resolve. */
  readonly person: PersonCard | null;
  /** The `snooze_statuses` label of their Away status, when they are snoozed with one. */
  readonly awayLabel: string | null;
  readonly reportReasons: readonly { readonly key: string; readonly label: string }[];
  readonly csrf: string;
  /** The server's instant at render. */
  readonly now: string;
  /** The `suggest_a_date` flag, resolved for this viewer (q406: asked when the draft is made). */
  readonly suggestable: boolean;
}

export function MatchCard({
  match,
  person,
  awayLabel,
  reportReasons,
  csrf,
  now,
  suggestable,
}: MatchCardProps): React.JSX.Element {
  const t = useTranslations('dating.matches');
  const name = person?.name ?? t('someone');

  const [extendResult, extendAction, extending] = useActionState(extendMatch, undefined);
  const [rematchResult, rematchAction, rematching] = useActionState(rematch, undefined);
  const [unmatchResult, unmatchAction, unmatching] = useActionState(unmatch, undefined);
  const [verifyResult, verifyAction, asking] = useActionState(askToVerify, undefined);
  const [suggestResult, suggestAction, suggesting] = useActionState(suggestDate, undefined);

  const move = firstMoveKey(match);
  const active = match.status === 'active';

  return (
    <article
      className={glassPanel('flex flex-col gap-3 p-4')}
      aria-label={name}
      data-testid="match-card"
      data-match-id={match.id}
    >
      <div className="flex flex-wrap items-center gap-3">
        {/*
          The kit's avatar (feature map §15, matching): the photo, else initials, and the
          verified ring. A photo the server marked sensitive is not drawn here:
          an avatar has no room for the cover's reveal and report, so it drops
          the picture rather than drawing it unasked (q633) — the initials stand
          in, and the person's full card keeps the cover.
        */}
        <Avatar
          size="lg"
          name={name}
          verified={person?.verified ?? false}
          {...(person?.photo == null || person.photo.sensitive ? {} : { src: person.photo.url })}
        />
        <h2 className="type-h3">{name}</h2>
        <span className="rounded-full border border-border px-2 py-0.5 type-caption">
          {t(`status.${match.status}`)}
        </span>
      </div>

      <p className="type-body-sm" data-testid="first-move">
        {t(`firstMove.${move}`, { name })}
      </p>

      {timerRunning(match) ? <Countdown expiresAt={match.expiresAt} now={now} /> : null}
      {active && match.pausedAt !== null ? (
        <p className="type-caption text-foreground-subtle">{t('paused')}</p>
      ) : null}

      {match.counterpartAway === null ? null : (
        <p className="type-caption text-foreground-muted" data-testid="away">
          {awayLabel === null ? t('away', { name }) : t('awayStatus', { name, status: awayLabel })}
          {match.counterpartAway.until === null
            ? null
            : ` ${t('awayUntil', { at: new Date(match.counterpartAway.until) })}`}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {match.conversationId === null ? null : (
          <Button asChild variant={match.chat.writable ? 'primary' : 'secondary'} size="sm">
            <Link href={`/messages/${match.conversationId}`}>{t('openChat')}</Link>
          </Button>
        )}

        {active && suggestable ? (
          <form action={suggestAction}>
            <CsrfField token={csrf} />
            <input type="hidden" name="matchId" value={match.id} />
            <Button type="submit" variant="uv" size="sm" disabled={suggesting}>
              {t('suggestDate')}
            </Button>
          </form>
        ) : null}

        {active && match.extend.allowed ? (
          <form action={extendAction}>
            <CsrfField token={csrf} />
            <input type="hidden" name="matchId" value={match.id} />
            <Button type="submit" variant="outline" size="sm" disabled={extending}>
              {t('extend', { hours: match.extend.hours })}
            </Button>
          </form>
        ) : null}

        {match.rematch.allowed ? (
          <form action={rematchAction}>
            <CsrfField token={csrf} />
            <input type="hidden" name="matchId" value={match.id} />
            <Button type="submit" variant="outline" size="sm" disabled={rematching}>
              {t('rematch')}
            </Button>
          </form>
        ) : null}

        {active && person !== null && !person.verified ? (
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

      {active && !match.extend.allowed && isPipelineStep(match.extend.reason) ? (
        <UpgradeNotice feature={t('extendFeature')} reason={match.extend.reason} />
      ) : null}
      {active && match.extend.reason === 'limit_reached' ? (
        <p className="type-caption text-foreground-subtle">{t('extendLimit')}</p>
      ) : null}
      {!match.rematch.allowed &&
      match.status === 'expired' &&
      isPipelineStep(match.rematch.reason) ? (
        <UpgradeNotice feature={t('rematchFeature')} reason={match.rematch.reason} />
      ) : null}

      <FormError result={suggestResult} />
      <FormError result={extendResult} />
      <FormError result={rematchResult} />
      <FormError result={verifyResult} />

      {match.status === 'unmatched' ? null : (
        <details className="rounded-md border border-border p-3">
          <summary className="cursor-pointer text-sm">{t('unmatch')}</summary>
          <form action={unmatchAction} className="mt-2 flex flex-col gap-2">
            <CsrfField token={csrf} />
            <input type="hidden" name="matchId" value={match.id} />
            <p className="type-caption text-foreground-muted">{t('unmatchExplain', { name })}</p>
            {reportReasons.length === 0 ? null : (
              <label className="flex flex-col gap-1 text-sm">
                {t('reportReason')}
                <select
                  name="reportReason"
                  defaultValue=""
                  className="rounded-input border border-border bg-surface-sunken px-2 py-1"
                >
                  <option value="">{t('noReport')}</option>
                  {reportReasons.map((reason) => (
                    <option key={reason.key} value={reason.key}>
                      {reason.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="flex flex-col gap-1 text-sm">
              {t('reportNote')}
              <textarea
                name="reportNote"
                rows={2}
                maxLength={2000}
                className="rounded-input border border-border bg-surface-sunken p-2"
              />
            </label>
            <FormError result={unmatchResult} />
            {unmatchResult?.ok === true ? (
              <output className="text-sm">
                {unmatchResult.data.reported ? t('unmatchedReported') : t('unmatched')}
              </output>
            ) : null}
            <Button
              type="submit"
              variant="danger"
              size="sm"
              disabled={unmatching}
              className="self-start"
            >
              {t('unmatchConfirm')}
            </Button>
          </form>
        </details>
      )}
    </article>
  );
}

/** "23 h 12 min left to make the first move" — minutes, from the server's instant first. */
export function Countdown({
  expiresAt,
  now,
}: {
  readonly expiresAt: string;
  readonly now: string;
}): React.JSX.Element {
  const t = useTranslations('dating.matches');
  const [instant, setInstant] = useState(() => new Date(now));

  useEffect(() => {
    const timer = setInterval(() => setInstant(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const { hours, minutes } = splitMinutes(minutesLeft(expiresAt, instant));
  return (
    <p className="type-caption text-foreground-muted" data-testid="match-countdown">
      {t('timeLeft', { hours, minutes })}
    </p>
  );
}
