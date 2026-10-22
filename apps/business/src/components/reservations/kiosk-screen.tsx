'use client';

/**
 * The tablet on the counter (P81b · `RST-1`, the full kiosk P97c · `RST-2`;
 * feature map §22 row 4: "self check-in, language, party size, requests, AI
 * wait, queue position, SMS alert, sync with host").
 *
 * ## Two things and a large font
 *
 * Joining the line and checking a booking in. Somebody is standing up, holding
 * nothing, possibly with a pushchair, and the person behind them is waiting —
 * so the controls are large, there is no navigation, and each answer is one
 * sentence the whole queue can read over a shoulder.
 *
 * ## Language is a link, and the screen's own
 *
 * The switch is a row of links (`?lang=`), each naming its language in that
 * language, because a guest who cannot read the current one must still find
 * theirs. Only languages this app can draw are offered (`kiosk-languages.ts`).
 * The screen is drawn in the choice and the join carries it as `locale`, which
 * the API texts the party in; the next guest gets the kiosk's first language
 * back when the party screen returns itself.
 *
 * ## Requests are buttons that submit keys
 *
 * `session.requestOptions` is a list of keys (q870); each is a checkbox whose
 * label is the app's own words in the screen's language and whose value is the
 * key, so the host reads "High chair" in theirs.
 *
 * ## The answer carries no name and no contact
 *
 * `KioskCheckInResult` is deliberately a time, a party size and an area, and
 * the party screen a place and a wait: the screen is public, and confirming
 * "Yes, Sarah Chen, table for two at eight" to whoever typed a guessed code
 * would be the leak. Guessing is what the route's throttle bucket exists for,
 * and why every refusal reads the same.
 *
 * ## After an answer, the screen returns itself to the next person
 *
 * Joining navigates to the party's own screen, which goes back to the start
 * on its own; a check-in resets its form and the sentence stays until somebody
 * starts typing again.
 */

import { useActionState } from 'react';
import type { KioskSession, KioskWaitlistResult } from '@jeiger/contracts';
import { Button, Checkbox, Input, buttonVariants, cn } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  checkInAtKiosk,
  joinFromKiosk,
  signInKiosk,
  signOutKiosk,
} from '@/actions/kiosk-device.actions';
import { FormMessage } from '@/components/form-message';
import { glass } from '@/components/glass';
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
  readonly requests: string;
  readonly requestsHint: string;
  readonly email: string;
  readonly emailHint: string;
  readonly emailConsent: string;
  readonly join: string;
  readonly checkInTitle: string;
  readonly checkInBody: string;
  readonly code: string;
  readonly checkIn: string;
  readonly checkedIn: string;
  readonly waiting: string;
  readonly closed: string;
  readonly language: string;
}

/** One language the guest may switch the screen to. */
export interface KioskLanguageLink {
  readonly tag: string;
  /** Its name in itself: "Español". */
  readonly name: string;
  readonly href: string;
  readonly current: boolean;
}

/** One request a guest may tap: the key the API stores, the words this screen shows. */
export interface KioskRequestOption {
  readonly key: string;
  readonly label: string;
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
    <form
      action={action}
      className={glass('mx-4 my-6 block max-w-md space-y-4 p-6 sm:mx-auto')}
      aria-label={copy.signIn}
    >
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
  locale,
  languages,
  requestOptions,
  floorLine,
  csrfField,
  copy,
}: {
  readonly session: KioskSession;
  /** The kiosk tag the screen is drawn in; `null` when it offers none this app can draw. */
  readonly locale: string | null;
  readonly languages: readonly KioskLanguageLink[];
  readonly requestOptions: readonly KioskRequestOption[];
  /** "3 tables free now, for up to 6" — worded by the page; `null` when the venue has no floor. */
  readonly floorLine: string | null;
  readonly csrfField: React.ReactNode;
  readonly copy: KioskScreenCopy;
}): React.JSX.Element {
  // A join that succeeds navigates to the party screen; only a refusal comes back here.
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

  const requestBoxes = (prefix: string): React.JSX.Element | null =>
    requestOptions.length === 0 ? null : (
      <fieldset className="space-y-2">
        <legend className="type-body font-medium">{copy.requests}</legend>
        <p className="text-sm text-foreground-muted">{copy.requestsHint}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {requestOptions.map((option) => (
            <Checkbox
              key={option.key}
              name="request"
              value={option.key}
              label={option.label}
              className="size-7"
              containerClassName="rounded-md border border-border p-3"
              data-testid={`${prefix}-request-${option.key}`}
            />
          ))}
        </div>
      </fieldset>
    );

  return (
    <div
      className={glass('mx-4 my-6 block max-w-2xl space-y-8 p-6 sm:mx-auto')}
      lang={locale ?? undefined}
    >
      <header className="space-y-3">
        {languages.length > 1 ? (
          <nav
            aria-label={copy.language}
            className="flex flex-wrap gap-2"
            data-testid="kiosk-languages"
          >
            {languages.map((language) => (
              <a
                key={language.tag}
                href={language.href}
                hrefLang={language.tag}
                lang={language.tag}
                aria-current={language.current ? 'true' : undefined}
                className={cn(
                  buttonVariants({ variant: 'secondary', size: 'lg' }),
                  language.current && 'border-brand bg-brand-soft',
                )}
                data-testid={`kiosk-language-${language.tag}`}
              >
                {language.name}
              </a>
            ))}
          </nav>
        ) : null}
        <h1 className="type-h1" data-testid="kiosk-business">
          {session.businessName}
        </h1>
        <p className="text-sm text-foreground-muted" data-testid="kiosk-waiting">
          {session.waitlist.open
            ? `${copy.waiting}: ${String(session.waitlist.partiesWaiting)}`
            : copy.closed}
        </p>
        {floorLine === null ? null : (
          <p className="text-sm" data-testid="kiosk-floor">
            {floorLine}
          </p>
        )}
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
          {locale === null ? null : <input type="hidden" name="locale" value={locale} />}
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
            <Input name="note" label={copy.note} size="lg" data-testid="kiosk-note" />
          </div>
          {requestBoxes('kiosk-join')}
          <div className="space-y-3">
            <Input
              name="email"
              type="email"
              autoComplete="email"
              label={copy.email}
              hint={copy.emailHint}
              size="lg"
              data-testid="kiosk-email"
            />
            <Checkbox
              name="emailConsent"
              label={copy.emailConsent}
              data-testid="kiosk-email-consent"
            />
          </div>
          <Submit size="lg" data-testid="kiosk-join">
            {copy.join}
          </Submit>
          <FormMessage state={joinState} />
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
        {requestBoxes('kiosk-checkin')}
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
