'use client';

/**
 * **Design with Canva** (TASK-177 · `EVT-18`; PRD §12 q1269, q1286): connect
 * Canva, open the event's 1080×1080 design in a new tab, and bring it back as
 * the event's cover. Drawn only where `can('canva.design')` allows and Canva
 * is available (flag `canva`, a client id, the secret in `api-core`).
 *
 * One self-contained component — its own form, CSRF token and event id — so
 * TASK-172's poster picker can take it as it is; until then it sits under the
 * Meetup form's cover photo. Each button is a `formAction`.
 *
 * **Canva's guidelines (TASK-234, the review of Version 2):** the section is
 * titled with Canva's own icon logo (`/brand/canva-icon.svg`, the file from
 * Canva's logo pack, unaltered: never recoloured, stretched or redrawn), with
 * at least 8px clear space around it; the connect button carries the same icon
 * with its words, since an icon alone may not be a button; once connected, the
 * panel says which Canva account it is and offers Disconnect beside it; and
 * the way back from Canva says how it went (`outcome`).
 */

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { CanvaStatus } from '@jeiger/contracts';

import type { CanvaOutcome } from '@/lib/canva-outcome';

import {
  connectCanva,
  disconnectCanva,
  importCanvaDesign,
  openCanvaDesign,
} from '@/actions/canva.actions';
import { CsrfField } from '@/components/forms/form-parts';

export interface CanvaCoverProps {
  readonly csrf: string;
  readonly eventId: string;
  readonly status: CanvaStatus;
  /** How the last connection attempt ended, from the callback's landing. */
  readonly outcome?: CanvaOutcome | null;
}

/** Canva's icon logo, as supplied. Decorative: the words beside it say "Canva". */
function CanvaIcon({ size }: { readonly size: number }): React.JSX.Element {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- Canva's SVG brand file, served as supplied
    <img src="/brand/canva-icon.svg" alt="" width={size} height={size} className="shrink-0" />
  );
}

export function CanvaCover({
  csrf,
  eventId,
  status,
  outcome = null,
}: CanvaCoverProps): React.JSX.Element {
  const t = useTranslations('events.details.canva');
  const router = useRouter();
  const [connected, connect, connecting] = useActionState(connectCanva, undefined);
  const [opened, openDesign, opening] = useActionState(openCanvaDesign, undefined);
  const [imported, importDesign, importing] = useActionState(importCanvaDesign, undefined);
  const [disconnected, disconnect, disconnecting] = useActionState(disconnectCanva, undefined);

  useEffect(() => {
    if (imported?.ok === true || disconnected?.ok === true) router.refresh();
  }, [imported, disconnected, router]);

  const ready = status.connected && status.status === 'connected';

  return (
    <form className="flex flex-col gap-2" aria-label={t('heading')} data-testid="canva-cover">
      <CsrfField token={csrf} />
      <input type="hidden" name="eventId" value={eventId} />
      <p className="flex items-center gap-2 text-sm font-medium">
        <span className="p-2">
          <CanvaIcon size={20} />
        </span>
        {t('heading')}
      </p>
      <p className="text-xs text-foreground-muted">{t('hint')}</p>
      {outcome === null || (outcome === 'connected' && !ready) ? null : (
        <p
          className={outcome === 'connected' ? 'text-xs' : 'text-xs text-danger'}
          // Not role=status: the import's <output> is the panel's one status.
          {...(outcome === 'connected' ? { 'aria-live': 'polite' as const } : { role: 'alert' })}
          data-testid="canva-outcome"
        >
          {t(`outcome.${outcome}`)}
        </p>
      )}
      {ready ? (
        <p className="text-sm" data-testid="canva-account">
          {status.displayName === null
            ? t('connected')
            : t('connectedAs', { name: status.displayName })}
        </p>
      ) : null}
      {ready ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            formAction={openDesign}
            loading={opening}
          >
            {t('design')}
          </Button>
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            formAction={importDesign}
            loading={importing}
          >
            {t('import')}
          </Button>
          <Button
            type="submit"
            size="sm"
            variant="ghost"
            formAction={disconnect}
            loading={disconnecting}
          >
            {t('disconnect')}
          </Button>
        </div>
      ) : (
        <div>
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            formAction={connect}
            loading={connecting}
          >
            <span className="-ml-1 flex items-center gap-2">
              <span className="p-2">
                <CanvaIcon size={16} />
              </span>
              {status.status === 'reconnect' ? t('reconnect') : t('connect')}
            </span>
          </Button>
        </div>
      )}
      {ready && opened?.ok === true ? (
        <a
          href={opened.data.editUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-sm underline"
        >
          {t('open')}
        </a>
      ) : null}
      {imported?.ok === true ? (
        <output className="text-xs" aria-live="polite">
          {imported.data.approved ? t('imported') : t('importedPending')}
        </output>
      ) : null}
      {(
        [
          ['connect', connected],
          ['design', opened],
          ['import', imported],
          ['disconnect', disconnected],
        ] as const
      ).map(([name, answer]) =>
        answer?.ok === false ? (
          <p key={name} className="text-xs text-danger" role="alert">
            {answer.message}
          </p>
        ) : null,
      )}
    </form>
  );
}
