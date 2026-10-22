'use client';

/**
 * Joining a restaurant's line (`RST-1`, feature map §22 row 2 "Consumer"; P81b).
 *
 * ## A phone number is a real choice, not a missing field
 *
 * With one, the restaurant texts when the table is ready and the guest gets a
 * link to watch their place. Without one, the restaurant calls the name across
 * the room — which is fine, and is what a lot of people want. The hint says
 * which will happen rather than nagging for a number.
 *
 * ## The quoted wait is the restaurant's answer, not this page's
 *
 * `quotedWaitMinutes` is decided once, at joining, by the model or the
 * heuristic behind it (`WaitEstimator`). A screen that recomputed it would be
 * a second estimate disagreeing with the one the guest was already told.
 */

import { useActionState, useState } from 'react';
import { waitlistPartyPath, type WaitlistJoinResult } from '@jeiger/contracts';
import { Input } from '@jeiger/ui';

import { glassPanel } from '@/lib/glass';
import { IDLE, type ActionResult } from '@/actions/action-result';
import { joinWaitlist } from '@/actions/waitlist.actions';
import { CsrfField, FormError, SubmitButton, errorFor } from '@/components/forms/form-parts';

export interface JoinCopy {
  readonly guestName: string;
  readonly partySize: string;
  readonly phone: string;
  readonly phoneHint: string;
  readonly note: string;
  readonly join: string;
  readonly joining: string;
  readonly joined: string;
  readonly position: string;
  readonly wait: string;
  readonly smsOn: string;
  readonly smsOff: string;
  readonly watch: string;
}

export function JoinForm({
  csrf,
  businessId,
  maxPartySize,
  copy,
}: {
  readonly csrf: string;
  readonly businessId: string;
  readonly maxPartySize: number;
  readonly copy: JoinCopy;
}): React.JSX.Element {
  const [state, action] = useActionState<ActionResult<WaitlistJoinResult> | undefined, FormData>(
    joinWaitlist,
    IDLE,
  );
  /*
   * Whether a number was given, so the answer can say which of the two will
   * happen. `WaitlistParty` deliberately carries no contact — only the
   * business's view of a party does — so this is the one place that knows, and
   * it knows because the person just typed it.
   */
  const [gaveNumber, setGaveNumber] = useState(false);

  if (state?.ok === true) {
    const party = state.data.party;
    return (
      <div className="space-y-2" data-testid="waitlist-joined">
        <p className="type-h3">{copy.joined}</p>
        <p className="text-sm">
          {party.position === null ? null : (
            <span data-testid="waitlist-position">
              {copy.position} {party.position}
            </span>
          )}
          {party.quotedWaitMinutes === null ? null : (
            <>
              {party.position === null ? '' : ' · '}
              <span data-testid="waitlist-quoted">
                {copy.wait} {party.quotedWaitMinutes}
              </span>
            </>
          )}
        </p>
        <p className="text-sm text-foreground-muted" data-testid="waitlist-sms">
          {gaveNumber ? copy.smsOn : copy.smsOff}
        </p>
        {/*
          The session-authenticated page. `statusToken` is answered only for a
          party with **no account** — this form always has one, so no bearer
          link is minted here and none is put on screen.

          A plain anchor rather than `next/link`: the path is built by a
          contracts helper and is not a literal `typedRoutes` can check.
        */}
        <a
          href={waitlistPartyPath(party.id)}
          className="text-sm text-link underline underline-offset-2"
          data-testid="waitlist-watch"
        >
          {copy.watch}
        </a>
      </div>
    );
  }

  return (
    <form action={action} className={glassPanel('space-y-4 p-5 sm:p-6')} data-testid="join-form">
      <CsrfField token={csrf} />
      <input type="hidden" name="businessId" value={businessId} />

      <Input
        name="guestName"
        label={copy.guestName}
        autoComplete="name"
        required
        error={errorFor(state, 'guestName')}
        data-testid="join-name"
      />
      <Input
        name="partySize"
        type="number"
        min={1}
        max={maxPartySize}
        label={copy.partySize}
        required
        error={errorFor(state, 'partySize')}
        data-testid="join-party"
      />
      <Input
        name="phone"
        type="tel"
        label={copy.phone}
        hint={copy.phoneHint}
        autoComplete="tel"
        error={errorFor(state, 'phone')}
        onChange={(event) => setGaveNumber(event.currentTarget.value.trim().length > 0)}
        data-testid="join-phone"
      />
      <Input name="note" label={copy.note} error={errorFor(state, 'note')} />

      <FormError result={state} />
      <SubmitButton pendingLabel={copy.joining}>{copy.join}</SubmitButton>
    </form>
  );
}
