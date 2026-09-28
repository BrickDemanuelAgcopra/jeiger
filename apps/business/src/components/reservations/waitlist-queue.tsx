'use client';

/**
 * The line (P81b · `RST-1`; feature map §22 row 2, "Manage queue").
 *
 * ## The order is the server's, and the screen does not re-sort it
 *
 * `waitlistLine` orders the queue under the waitlist lock — first come, first
 * served — and the API answers it in that order with each party's `position`.
 * Sorting here would be a second ordering rule that disagrees the moment two
 * parties join in the same second, and the one that decides who gets the next
 * table is the server's.
 *
 * ## Notify-next and Notify are different acts
 *
 * The panel's own button asks "a table for four is free — who is next that it
 * seats?", and the server walks the line under its lock. A row's own Notify
 * says "tell *this* party", for when the order is not what should happen. The
 * first is the ordinary case and is why the ordering decision never leaves the
 * server.
 *
 * ## What each row offers is what the service would accept
 *
 * `waitlistHostActionsFor` is derived from the same transition table
 * `WaitlistService.hostAction` asks, so a party already told their table is
 * ready is not offered Notify again — telling somebody twice is the failure
 * the "told once" rule exists to prevent.
 */

import {
  waitlistHostActionsFor,
  type BusinessWaitlistParty,
  type WaitlistHostActionName,
} from '@jeiger/contracts';
import { Badge, Input } from '@jeiger/ui';

import {
  addWalkIn,
  markPartyNoShow,
  notifyNextParty,
  notifyParty,
  removeParty,
  seatParty,
} from '@/actions/waitlist.actions';
import { ActionForm, Submit, type ConsoleAction } from '@/components/action-form';
import { keyLabel } from '@/lib/floor';

export interface WaitlistCopy {
  readonly guestName: string;
  readonly partySize: string;
  readonly phone: string;
  readonly phoneHint: string;
  readonly note: string;
  readonly add: string;
  readonly added: string;
  readonly tableSize: string;
  readonly tableSizeHint: string;
  readonly notifyNext: string;
  readonly notified: string;
  readonly actions: Readonly<Record<WaitlistHostActionName, string>>;
  readonly done: string;
  readonly saved: string;
  readonly position: string;
  readonly quoted: string;
  readonly noPhone: string;
  readonly statuses: Readonly<Record<string, string>>;
  readonly requestsLabel: string;
  /** The app's words for each request key it knows; an unknown key reads its own name. */
  readonly requestLabels: Readonly<Record<string, string>>;
}

const ACTIONS: Readonly<Record<WaitlistHostActionName, ConsoleAction<BusinessWaitlistParty>>> = {
  notify: notifyParty,
  seat: seatParty,
  remove: removeParty,
  no_show: markPartyNoShow,
};

export function AddWalkInForm({
  businessId,
  csrfField,
  copy,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
  readonly copy: WaitlistCopy;
}): React.JSX.Element {
  return (
    <ActionForm
      action={addWalkIn}
      csrfField={csrfField}
      hidden={{ businessId }}
      success={copy.added}
      label={copy.add}
    >
      <div className="grid items-end gap-3 sm:grid-cols-4">
        <Input name="guestName" label={copy.guestName} data-testid="walkin-name" />
        <Input
          name="partySize"
          type="number"
          min={1}
          label={copy.partySize}
          data-testid="walkin-party"
        />
        <Input name="phone" type="tel" label={copy.phone} hint={copy.phoneHint} />
        <Input name="note" label={copy.note} />
      </div>
      <Submit data-testid="walkin-add">{copy.add}</Submit>
    </ActionForm>
  );
}

export function NotifyNextForm({
  businessId,
  csrfField,
  copy,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
  readonly copy: WaitlistCopy;
}): React.JSX.Element {
  return (
    <ActionForm
      action={notifyNextParty}
      csrfField={csrfField}
      hidden={{ businessId }}
      success={copy.notified}
      label={copy.notifyNext}
    >
      <div className="flex flex-wrap items-end gap-3">
        <Input
          name="tableSize"
          type="number"
          min={1}
          label={copy.tableSize}
          hint={copy.tableSizeHint}
          containerClassName="max-w-40"
          data-testid="notify-next-size"
        />
        <Submit data-testid="notify-next">{copy.notifyNext}</Submit>
      </div>
    </ActionForm>
  );
}

export function WaitlistRow({
  businessId,
  party,
  csrfField,
  copy,
}: {
  readonly businessId: string;
  readonly party: BusinessWaitlistParty;
  readonly csrfField: React.ReactNode;
  readonly copy: WaitlistCopy;
}): React.JSX.Element {
  const offered = waitlistHostActionsFor(party.status);

  return (
    <div
      className="space-y-2 py-3"
      data-testid="waitlist-party"
      data-status={party.status}
      data-party-id={party.id}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-medium">
          <span data-testid="waitlist-name">{party.guestName ?? '—'}</span>
          {' · '}
          <span data-testid="waitlist-size">{party.partySize}</span>
        </p>
        <Badge
          tone={
            party.status === 'notified' ? 'warning' : party.status === 'waiting' ? 'uv' : 'neutral'
          }
          data-testid="waitlist-status"
        >
          {copy.statuses[party.status] ?? party.status}
        </Badge>
      </div>

      <p className="text-sm text-foreground-muted">
        {party.position === null ? null : (
          <span data-testid="waitlist-position">
            {copy.position} {party.position}
          </span>
        )}
        {party.quotedWaitMinutes === null ? null : (
          <>
            {party.position === null ? '' : ' · '}
            <span data-testid="waitlist-quoted">
              {copy.quoted} {party.quotedWaitMinutes}
            </span>
          </>
        )}
        {/*
          Whether a party can be texted at all is worth showing: a party with
          no number is one somebody has to call across the room, and "we told
          them" is not true for them.
        */}
        {party.guestPhone === null ? <> · {copy.noPhone}</> : <> · {party.guestPhone}</>}
      </p>

      {party.note === null ? null : <p className="text-sm">{party.note}</p>}

      {/*
        P97c: the requests a guest tapped at the kiosk, stored as keys (q870)
        and read here in the host's own language.
      */}
      {party.requests.length === 0 ? null : (
        <p className="text-sm" data-testid="waitlist-requests">
          {copy.requestsLabel}:{' '}
          {party.requests.map((key) => keyLabel(key, copy.requestLabels)).join(', ')}
        </p>
      )}

      {offered.length === 0 ? (
        <p className="text-sm text-foreground-muted" data-testid="waitlist-done">
          {copy.done}
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {offered.map((action) => (
            <ActionForm
              key={action}
              action={ACTIONS[action]}
              csrfField={csrfField}
              hidden={{ businessId, partyId: party.id }}
              success={copy.saved}
              className="contents"
              label={copy.actions[action]}
            >
              <Submit
                size="sm"
                variant={action === 'notify' || action === 'seat' ? 'primary' : 'secondary'}
                data-testid={`waitlist-action-${action}`}
              >
                {copy.actions[action]}
              </Submit>
            </ActionForm>
          ))}
        </div>
      )}
    </div>
  );
}
