'use client';

/**
 * Invite people to a Meetup by email (TASK-174 · `NOT-3`; PRD §12
 * q1277–q1279), on the edit page beside the guest list.
 *
 * Two steps. **Check the list**: typed lines or one CSV/XLSX file go to the
 * API's preview, which stores nothing and answers who would be invited and
 * each line's problem. **Send**: the rows the preview kept go back — the API
 * checks them again — with this drawing's `Idempotency-Key`, and the answer
 * says how many went and how many could not (those are resent from the list).
 *
 * The forms dispatch from `onSubmit` (`useKeptForm`), so a refusal keeps what
 * was typed.
 */

import { useEffect, useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

import {
  previewMeetupInvitations,
  sendMeetupInvitations,
} from '@/actions/meetup-invitations.actions';
import { EventFields } from '@/components/events/event-fields';
import { errorFor, FormError } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';

export function MeetupInvitePanel({
  csrf,
  eventId,
  published,
}: {
  readonly csrf: string;
  readonly eventId: string;
  /** Sending needs the page the links open (q1277). */
  readonly published: boolean;
}): React.JSX.Element {
  const t = useTranslations('events.meetupInvite');
  const router = useRouter();
  const id = useId();
  const preview = useKeptForm(previewMeetupInvitations);
  const send = useKeptForm(sendMeetupInvitations);
  // The preview a send went out for is put away once it went; the next check
  // draws again. Recorded when Send is pressed, so a failed send leaves it.
  const [sentFrom, setSentFrom] = useState<unknown>(null);
  const shown =
    preview.result?.ok === true && !(send.result?.ok === true && sentFrom === preview.result)
      ? preview.result
      : null;
  const rows = shown?.data.rows ?? [];
  const problems = shown?.data.problems ?? [];

  useEffect(() => {
    if (send.result?.ok === true) router.refresh();
  }, [send.result, router]);

  return (
    <section
      className="flex flex-col gap-4"
      aria-labelledby={`${id}-heading`}
      data-testid="meetup-invite"
    >
      <h3 id={`${id}-heading`} className="type-title">
        {t('heading')}
      </h3>
      <form {...preview.formProps} className="flex flex-col gap-3" aria-label={t('checkLabel')}>
        <EventFields csrf={csrf} eventId={eventId} />
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-text`} className="text-sm font-medium">
            {t('textLabel')}
          </label>
          <textarea
            id={`${id}-text`}
            name="text"
            rows={5}
            maxLength={200_000}
            aria-describedby={`${id}-text-hint`}
            aria-invalid={errorFor(preview.result, 'text') === undefined ? undefined : true}
            className="rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <p id={`${id}-text-hint`} className="text-xs text-foreground-muted">
            {errorFor(preview.result, 'text') ?? t('textHint')}
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-file`} className="text-sm font-medium">
            {t('fileLabel')}
          </label>
          <input
            id={`${id}-file`}
            name="file"
            type="file"
            accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            aria-describedby={`${id}-file-hint`}
          />
          <p id={`${id}-file-hint`} className="text-xs text-foreground-muted">
            {errorFor(preview.result, 'file') ?? t('fileHint')}
          </p>
        </div>
        <FormError result={preview.result} />
        <div>
          <Button type="submit" variant="secondary" loading={preview.pending}>
            {t('check')}
          </Button>
        </div>
      </form>

      {shown === null ? null : (
        <div className="flex flex-col gap-3" data-testid="meetup-invite-preview">
          <output className="text-sm">
            {t('summary', {
              count: rows.length,
              problems: problems.length,
              remaining: shown.data.remaining,
            })}
          </output>
          {problems.length === 0 ? null : (
            <ul className="flex flex-col gap-1 text-sm text-danger" aria-label={t('problemsLabel')}>
              {problems.map((problem) => (
                <li key={`${String(problem.line)}:${problem.code}`}>{problem.message}</li>
              ))}
            </ul>
          )}
          {rows.length === 0 ? null : (
            <ul className="flex flex-col gap-1 text-sm" aria-label={t('rowsLabel')}>
              {rows.map((row) => (
                <li key={row.email}>
                  {row.name} · {row.email}
                </li>
              ))}
            </ul>
          )}
          {rows.length === 0 ? null : (
            <form
              action={send.formProps.action}
              onSubmit={(event) => {
                // One press, one decision, one key; a second press is another
                // batch, and the API refuses the addresses already invited.
                const key = event.currentTarget.elements.namedItem('idempotencyKey');
                if (key instanceof HTMLInputElement) key.value = crypto.randomUUID();
                setSentFrom(preview.result);
                send.formProps.onSubmit(event);
              }}
              className="flex flex-col gap-2"
              aria-label={t('sendLabel')}
            >
              <EventFields csrf={csrf} eventId={eventId} />
              <input type="hidden" name="idempotencyKey" defaultValue="" />
              <input
                type="hidden"
                name="rows"
                value={JSON.stringify(rows.map(({ name, email }) => ({ name, email })))}
              />
              {published ? null : <p className="text-sm">{t('publishFirst')}</p>}
              <FormError result={send.result} />
              <div>
                <Button type="submit" loading={send.pending} disabled={!published}>
                  {t('send', { count: rows.length })}
                </Button>
              </div>
            </form>
          )}
        </div>
      )}

      {send.result?.ok === true ? (
        <output className="text-sm" aria-live="polite" data-testid="meetup-invite-result">
          {t('sent', { sent: send.result.data.sent, failed: send.result.data.sendErrors })}
        </output>
      ) : null}
    </section>
  );
}
