'use client';

/**
 * Share Date — the dater's panel (P72 · `DATE-6`, over P69's API).
 *
 * ## The link is shown once
 *
 * `POST /events/:id/share-date` is the only answer that carries the URL; the
 * server keeps only its hash (ADR-054's recipe). So the panel shows the URL from
 * the create's answer, says it will not be shown again, and never re-reads it.
 * Reloading the page leaves the live share listed (contacts, views, expiry) with
 * no link — making another revokes the last (one live link per owner and date).
 *
 * ## Nothing to keep in sync
 *
 * The page a contact opens reads the live event each time, so a venue or a time
 * change needs no action here; the expiry follows the date's end.
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { DateShare } from '@jeiger/contracts';

import { glassPanel } from '@/components/events/panels';
import { revokeDateShare, shareDate } from '@/actions/dating.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';

const INPUT = 'rounded-input border border-border bg-surface-sunken px-2 py-1 text-sm';

export function ShareDatePanel({
  eventId,
  share,
  csrf,
}: {
  readonly eventId: string;
  /** The live share, without its link; `null` when there is none. */
  readonly share: DateShare | null;
  readonly csrf: string;
}): React.JSX.Element {
  const t = useTranslations('events.shareDate');
  const [rows, setRows] = useState(1);
  const {
    result: created,
    pending: creating,
    formProps: createActionForm,
  } = useKeptForm(shareDate, { resetOnSuccess: true });
  const [revoked, revokeAction, revoking] = useActionState(revokeDateShare, undefined);

  const live = revoked?.ok === true ? null : created?.ok === true ? created.data.share : share;

  return (
    <section
      aria-labelledby="share-date-heading"
      className={glassPanel({ className: 'gap-3' })}
      data-testid="share-date-panel"
    >
      <h2 id="share-date-heading" className="type-h3">
        {t('heading')}
      </h2>
      <p className="type-body-sm text-foreground-muted">{t('explain')}</p>

      {created?.ok === true && revoked?.ok !== true ? (
        <div className="flex flex-col gap-1 rounded-md border border-border p-3">
          <label htmlFor="share-url" className="text-sm font-semibold">
            {t('link')}
          </label>
          <input
            id="share-url"
            readOnly
            value={created.data.url}
            className={INPUT}
            onFocus={(event) => event.target.select()}
          />
          <p className="type-caption text-foreground-subtle">{t('onlyOnce')}</p>
        </div>
      ) : null}

      {live === null ? null : (
        <div className="flex flex-col gap-1 text-sm">
          <p>
            {live.expiresAt === null
              ? t('liveNoExpiry')
              : t('live', { at: new Date(live.expiresAt) })}
          </p>
          {live.contacts.length === 0 ? null : (
            <p>{t('sentTo', { names: live.contacts.map((contact) => contact.name).join(', ') })}</p>
          )}
          <p className="text-foreground-muted">{t('views', { count: live.viewCount })}</p>
          <form action={revokeAction}>
            <CsrfField token={csrf} />
            <input type="hidden" name="eventId" value={eventId} />
            <Button type="submit" size="sm" variant="danger" disabled={revoking}>
              {t('revoke')}
            </Button>
          </form>
        </div>
      )}
      {revoked?.ok === true ? <output className="text-sm">{t('revoked')}</output> : null}

      <form {...createActionForm} className="flex flex-col gap-2">
        <CsrfField token={csrf} />
        <input type="hidden" name="eventId" value={eventId} />
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-semibold">{t('contacts')}</legend>
          {Array.from({ length: rows }, (_, index) => (
            <div key={index} className="flex flex-wrap gap-2">
              <label className="flex flex-col gap-1 text-sm">
                {t('contactName')}
                <input name="contactName" className={INPUT} maxLength={80} />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                {t('contactValue')}
                <input name="contactValue" className={INPUT} maxLength={254} />
              </label>
            </div>
          ))}
          {rows < 20 ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setRows(rows + 1)}
              className="self-start"
            >
              {t('addContact')}
            </Button>
          ) : null}
        </fieldset>
        <FormError result={created} />
        <FormError result={revoked} />
        <Button type="submit" disabled={creating} className="self-start">
          {live === null ? t('create') : t('replace')}
        </Button>
      </form>
    </section>
  );
}
