'use client';

/**
 * The tablet on the counter (P81b · `RST-1`; feature map §22 row 4: "self
 * check-in, language, party size, requests, AI wait, queue position, SMS
 * alert, sync with host").
 *
 * ## Two things and a large font
 *
 * Joining the line and checking a booking in. Somebody is standing up, holding
 * nothing, possibly with a pushchair, and the person behind them is waiting —
 * so the controls are large, there is no navigation, and each answer is one
 * sentence the whole queue can read over a shoulder.
 *
 * ## The answer carries no name and no contact
 *
 * `KioskCheckInResult` is deliberately a time, a party size and an area: the
 * screen is public, and confirming "Yes, Sarah Chen, table for two at eight"
 * to whoever typed a guessed code would be the leak. Guessing is what the
 * route's throttle bucket exists for, and why every refusal reads the same.
 *
 * ## After an answer, the screen returns itself to the next person
 *
 * A result left on screen is the previous customer's business. The forms reset
 * on success and the sentence stays until somebody starts typing again.
 */

import { useActionState } from 'react';
import type { KioskSession, KioskWaitlistResult } from '@jeiger/contracts';
import { Button, Input } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  checkInAtKiosk,
  joinFromKiosk,
  signInKiosk,
  signOutKiosk,
} from '@/actions/kiosk-device.actions';
import { FormMessage } from '@/components/form-message';
import { Submit } from '@/components/action-form';

export interface KioskScreenCopy {
  readonly signInTitle: string;
  readonly signInBody: string;
  readonly token: string;
  readonly signIn: string;
  readonly signOut: string;
  readonly joinTitle: string;
  readonly joinBody: string;
  readonly guestName: string;
  readonly partySize: string;
  readonly phone: string;
  readonly phoneHint: string;
  readonly note: string;
  readonly join: string;
  readonly joined: string;
  readonly position: string;
  readonly wait: string;
  readonly smsOn: string;
  readonly smsOff: string;
  readonly checkInTitle: string;
  readonly checkInBody: string;
  readonly code: string;
  readonly checkIn: string;
  readonly checkedIn: string;
  readonly waiting: string;
  readonly closed: string;
}

/** The sign-in form, for a tablet that holds no token yet. */
export function KioskSignIn({
  csrfField,
  copy,
}: {
  readonly csrfField: React.ReactNode;
  readonly copy: KioskScreenCopy;
}): React.JSX.Element {
  const [state, action] = useActionState<
    ActionResult<{ businessName: string }> | undefined,
    FormData
  >(signInKiosk, IDLE);

  return (
    <form action={action} className="mx-auto max-w-md space-y-4 p-6" aria-label={copy.signIn}>
      <h1 className="type-h2">{copy.signInTitle}</h1>
      <p className="text-sm text-foreground-muted">{copy.signInBody}</p>
      {csrfField}
      <Input
        name="token"
        label={copy.token}
        mono
        autoComplete="off"
        // `type="password"` deliberately: the token is a credential and the
        // tablet is set up in a room with customers in it.
        type="password"
        data-testid="kiosk-signin-token"
      />
      <Submit data-testid="kiosk-signin">{copy.signIn}</Submit>
      <FormMessage state={state} />
    </form>
  );
}

export function KioskScreen({
  session,
  csrfField,
  copy,
}: {
  readonly session: KioskSession;
  readonly csrfField: React.ReactNode;
  readonly copy: KioskScreenCopy;
}): React.JSX.Element {
  const [joinState, joinAction] = useActionState<
    ActionResult<KioskWaitlistResult> | undefined,
    FormData
  >(joinFromKiosk, IDLE);
  const [checkState, checkAction] = useActionState<
    ActionResult<{ startsAt: string; partySize: number; areaName: string | null }> | undefined,
    FormData
  >(checkInAtKiosk, IDLE);
  const [, signOutAction] = useActionState<ActionResult<null> | undefined, FormData>(
    signOutKiosk,
    IDLE,
  );

  return (
    <div className="mx-auto max-w-2xl space-y-8 p-6">
      <header className="space-y-1">
        <h1 className="type-h1" data-testid="kiosk-business">
          {session.businessName}
        </h1>
        <p className="text-sm text-foreground-muted" data-testid="kiosk-waiting">
          {session.waitlist.open
            ? `${copy.waiting}: ${String(session.waitlist.partiesWaiting)}`
            : copy.closed}
        </p>
      </header>

      {/*
        Joining is offered only while the restaurant's own switch is on. The
        API refuses `waitlist_closed` either way; drawing the form regardless
        would have somebody fill it in and then be told no.
      */}
      {session.waitlist.open ? (
        <form action={joinAction} className="space-y-4" aria-label={copy.join}>
          <h2 className="type-h3">{copy.joinTitle}</h2>
          <p className="text-sm text-foreground-muted">{copy.joinBody}</p>
          {csrfField}
          <div className="grid gap-3 sm:grid-cols-2">
            <Input name="guestName" label={copy.guestName} size="lg" data-testid="kiosk-name" />
            <Input
              name="partySize"
              type="number"
              min={1}
              max={session.waitlist.maxPartySize}
              label={copy.partySize}
              size="lg"
              data-testid="kiosk-party"
            />
            <Input
              name="phone"
              type="tel"
              label={copy.phone}
              hint={copy.phoneHint}
              size="lg"
              data-testid="kiosk-phone"
            />
            <Input name="note" label={copy.note} size="lg" />
          </div>
          <Submit size="lg" data-testid="kiosk-join">
            {copy.join}
          </Submit>
          <FormMessage state={joinState} />
          {joinState?.ok === true ? (
            <output className="type-h3 block" data-testid="kiosk-joined">
              {copy.joined}
              {joinState.data.position === null
                ? ''
                : ` · ${copy.position} ${String(joinState.data.position)}`}
              {joinState.data.quotedWaitMinutes === null
                ? ''
                : ` · ${copy.wait} ${String(joinState.data.quotedWaitMinutes)}`}
              {' · '}
              {joinState.data.smsUpdates ? copy.smsOn : copy.smsOff}
            </output>
          ) : null}
        </form>
      ) : null}

      <form action={checkAction} className="space-y-4" aria-label={copy.checkIn}>
        <h2 className="type-h3">{copy.checkInTitle}</h2>
        <p className="text-sm text-foreground-muted">{copy.checkInBody}</p>
        {csrfField}
        <Input
          name="code"
          label={copy.code}
          mono
          size="lg"
          autoComplete="off"
          // The API normalises it; upper-casing here is only so somebody
          // reading their own phone sees what they typed match what is printed.
          className="uppercase"
          data-testid="kiosk-code"
        />
        <Submit size="lg" data-testid="kiosk-checkin">
          {copy.checkIn}
        </Submit>
        <FormMessage state={checkState} />
        {checkState?.ok === true ? (
          <output className="type-h3 block" data-testid="kiosk-checked-in">
            {copy.checkedIn}
          </output>
        ) : null}
      </form>

      {/*
        Small and at the bottom: it is for the person setting the tablet up, not
        for a customer. Signing out forgets the token on this device only — the
        kiosk itself is revoked from the dashboard.
      */}
      <form action={signOutAction}>
        {csrfField}
        <Button type="submit" variant="ghost" size="sm" data-testid="kiosk-signout">
          {copy.signOut}
        </Button>
      </form>
    </div>
  );
}
