'use client';

/**
 * The code to show at the door (`RSVP-3`; P86c · TASK-086c; ADR-054, ADR-103
 * §6; feature map §14 row 4, Consumer column "Show QR").
 *
 * ## It is a button, not a page load
 *
 * Minting **replaces** the stored hash, which is the whole mechanism: showing
 * your own code again is what makes a screenshot somebody forwarded stop
 * working. A page that minted on render would therefore invalidate the code in
 * somebody's hand every time they refreshed — or every time Next re-rendered
 * the route — so the person asks for it, and the token lives in this
 * component's state and nowhere else.
 *
 * `sessionStorage` was considered and rejected for the reason the RPS seal
 * chose it (P62, PRD §12 q352) and this does not: a seal must survive a reload
 * because the game is still running, while a code that did not survive one is
 * simply re-minted, which is the safer of the two.
 *
 * ## What the QR carries
 *
 * The **bare token** — not a URL (`ATTENDEE_QR_ECC`'s note in contracts). A
 * URL would put a bearer credential in an address bar, a history entry and a
 * `Referer`; a bare 43-character string is inert to every scanner but the
 * organizer's. The same string is shown as text beneath, because a door with a
 * broken camera is still a door and the scanner takes a typed code.
 */

import { useActionState, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import { ATTENDEE_QR_BORDER, ATTENDEE_QR_ECC, qrPathData } from '@jeiger/contracts';
import { encode } from 'uqr';

import type { ActionResult } from '@/actions/action-result';
import { mintAttendeeCode } from '@/actions/attendance.actions';
import { EventFields } from '@/components/events/event-fields';
import { FormError } from '@/components/forms/form-parts';
import { CHECK_IN_REFUSALS } from '@/lib/attendance-view';
import { isKnownRefusal } from '@/lib/refusal-copy';

export function AttendeeCode({
  csrf,
  eventId,
}: {
  readonly csrf: string;
  readonly eventId: string;
}): React.JSX.Element {
  const t = useTranslations('events.ticket');
  const [result, formAction, pending] = useActionState(mintAttendeeCode, undefined);
  const token = result?.ok === true ? result.data.token : null;

  return (
    <div className="flex flex-col gap-4">
      <form action={formAction} className="flex flex-col gap-2">
        <EventFields csrf={csrf} eventId={eventId} />
        <Button type="submit" loading={pending} className="self-start" data-testid="mint-code">
          {token === null ? t('show') : t('showAgain')}
        </Button>
        <Refusal result={result} />
      </form>

      {token === null ? (
        <p className="type-body-sm text-foreground-muted">{t('explain')}</p>
      ) : (
        <>
          <QrCode value={token} label={t('qrLabel')} />
          <div className="flex flex-col gap-1">
            <p className="type-label">{t('typedLabel')}</p>
            <code
              className="break-all rounded-md border border-border bg-surface-muted px-3 py-2 font-mono text-sm"
              data-testid="attendee-token"
            >
              {token}
            </code>
          </div>
          <p className="type-body-sm text-foreground-muted">{t('replaced')}</p>
        </>
      )}
    </div>
  );
}

/**
 * The matrix as one SVG path, drawn in module units and scaled by the viewBox.
 *
 * `qrPathData` is in contracts because the phone draws the same code from the
 * same encoder; one thousand `<rect>`s would be one thousand DOM nodes, and
 * `dangerouslySetInnerHTML` over a rendered SVG string would put a sanitiser
 * in the way of a code that has to be exact.
 */
export function QrCode({
  value,
  label,
  className,
}: {
  readonly value: string;
  readonly label: string;
  readonly className?: string;
}): React.JSX.Element {
  const { size, path } = useMemo(() => {
    const encoded = encode(value, { ecc: ATTENDEE_QR_ECC, border: ATTENDEE_QR_BORDER });
    return { size: encoded.size, path: qrPathData(encoded.data) };
  }, [value]);

  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      // oxlint-disable-next-line prefer-tag-over-role -- an inline vector cannot be an <img>
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
      className={className ?? 'h-64 w-64 rounded-md bg-white p-3'}
      data-testid="attendee-qr"
    >
      <path d={path} fill="#000" />
    </svg>
  );
}

function Refusal<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('events.ticket');
  if (result === undefined || result.ok) return null;
  if (!isKnownRefusal(CHECK_IN_REFUSALS, result.code)) return <FormError result={result} />;
  return (
    <p role="alert" className="text-sm text-danger" data-testid="ticket-refusal">
      {t(`refused.${result.code ?? ''}`)}
    </p>
  );
}
