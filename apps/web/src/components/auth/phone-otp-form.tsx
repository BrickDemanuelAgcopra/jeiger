'use client';

/**
 * Phone registration (`AUTH-1`, `AUTH-2`) — a two-step OTP exchange.
 *
 * ## The challenge is state, not a route
 *
 * Step one sends a code and gets back a `challengeId`; step two spends it. The
 * challenge lives in React state rather than in the URL or a cookie, for the
 * same reason the `mfaToken` does: it is short-lived, single-purpose, and has
 * no business surviving a page reload or appearing in browser history.
 *
 * Reloading therefore starts over, which is correct — `OtpChallengeResponse`
 * carries `attemptsRemaining` and `resendsRemaining`, and a challenge resumed
 * from a bookmark would be one whose counters the page cannot see.
 *
 * ## Five limits, and the page surfaces three of them
 *
 * The API enforces five (wrong guesses, copies of a challenge, the gap between
 * them, per-number per hour, per-IP per hour). The first three are per-challenge
 * and come back on every response, so the form can say "two tries left" and
 * "you can resend in 45s" instead of letting somebody discover a limit by
 * hitting it. The last two fail closed on the server and surface as an ordinary
 * rate-limit message — they are deliberately not counted down, because a
 * countdown would tell an attacker exactly how long to wait.
 *
 * ## A password is still required
 *
 * `RegisterByPhoneRequestSchema` states why: phone is an alternative
 * *identifier*, not an alternative to holding a credential — "an account whose
 * only way in is an SMS belongs to whoever holds the SIM".
 */

import Link from 'next/link';
import { useActionState, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Input } from '@jeiger/ui';
import type { OtpChallengeResponse } from '@jeiger/contracts';

import {
  registerByPhoneAction,
  resendPhoneOtpAction,
  startPhoneOtpAction,
} from '@/actions/auth.actions';
import type { ActionResult } from '@/actions/action-result';
import type { Viewer } from '@/lib/viewer';
import { CaptchaField } from '@/components/auth/captcha-field';
import { CsrfField, errorFor, FormError, SubmitButton } from '@/components/forms/form-parts';

/** The consent line's link to the privacy policy (a `t.rich` tag renderer). */
function privacyLink(chunks: React.ReactNode): React.JSX.Element {
  return (
    <Link href="/legal/privacy" className="underline underline-offset-4">
      {chunks}
    </Link>
  );
}

export function PhoneOtpForm({ csrf }: { readonly csrf: string }): React.JSX.Element {
  const t = useTranslations('auth.phone');
  const tf = useTranslations('auth.fields');

  const [phone, setPhone] = useState('');
  /**
   * The challenge the user chose to abandon, if any.
   *
   * Held as the *value* rather than a boolean so a later result — which is a
   * different object — is picked up automatically. That is what lets the
   * challenge be **derived during render** instead of promoted by an effect:
   * `setState` inside an effect starts a second render for something already
   * known during the first.
   */
  const [dismissed, setDismissed] = useState<OtpChallengeResponse | undefined>(undefined);

  const [startResult, startAction] = useActionState<
    ActionResult<OtpChallengeResponse> | undefined,
    FormData
  >(startPhoneOtpAction, undefined);

  const [resendResult, resendAction] = useActionState<
    ActionResult<OtpChallengeResponse> | undefined,
    FormData
  >(resendPhoneOtpAction, undefined);

  const [registerResult, registerAction] = useActionState<
    ActionResult<{ user: Viewer }> | undefined,
    FormData
  >(registerByPhoneAction, undefined);

  /*
   * Whichever action last produced a challenge, derived during render. A resend
   * supersedes the original because it carries fresh `attemptsRemaining` and
   * `resendsRemaining` counters.
   */
  const latest =
    resendResult?.ok === true
      ? resendResult.data
      : startResult?.ok === true
        ? startResult.data
        : undefined;

  const challenge = latest === dismissed ? undefined : latest;

  const secondsLeft = useResendCountdown(challenge?.resendAvailableInSeconds ?? 0);

  if (challenge === undefined) {
    return (
      <form action={startAction} className="flex flex-col gap-4" noValidate>
        <CsrfField token={csrf} />
        <FormError result={startResult} />

        <Input
          label={tf('phone')}
          name="phone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          required
          hint={tf('phoneHint')}
          value={phone}
          onChange={(event) => setPhone(event.target.value)}
          error={errorFor(startResult, 'phone')}
        />

        {/* What a carrier's 10DLC review looks for beside a phone field (PRD §12 q1340). */}
        <p className="text-sm text-foreground-muted" data-testid="sms-consent">
          {t.rich('smsConsent', { link: privacyLink })}
        </p>

        <CaptchaField />

        <SubmitButton pendingLabel={t('sending')}>{t('sendCode')}</SubmitButton>
      </form>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <form action={registerAction} className="flex flex-col gap-4" noValidate>
        <CsrfField token={csrf} />
        <input type="hidden" name="challengeId" value={challenge.challengeId} />

        <FormError result={registerResult} />

        <Input
          label={t('codeLabel')}
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          mono
          required
          hint={t('codeHint', { length: 6, phone })}
          error={errorFor(registerResult, 'code')}
        />

        {/* The name sits above the password, as on the email form: a suggested
            password can fill the box after the password box (owner 2026-11-21). */}
        <Input
          label={tf('displayName')}
          name="displayName"
          autoComplete="nickname"
          error={errorFor(registerResult, 'displayName')}
        />

        <Input
          label={tf('password')}
          name="password"
          type="password"
          autoComplete="new-password"
          required
          error={errorFor(registerResult, 'password')}
        />

        <p className="text-sm text-foreground-muted" aria-live="polite">
          {challenge.attemptsRemaining} attempts remaining
        </p>

        <SubmitButton pendingLabel={t('verifying')}>{t('verify')}</SubmitButton>
      </form>

      <form action={resendAction} className="flex flex-col gap-2">
        <CsrfField token={csrf} />
        <input type="hidden" name="challengeId" value={challenge.challengeId} />
        <FormError result={resendResult} />

        {secondsLeft > 0 ? (
          <p className="text-sm text-foreground-muted" aria-live="polite">
            {t('resendIn', { seconds: secondsLeft })}
          </p>
        ) : (
          <>
            {/* `otp_resend` is in `security.captcha_required_on` by default
                (`AUTH-4`), for both buttons below. Mounted only once a copy may
                be asked for, so each countdown ends with a fresh widget — a
                token is single-use. */}
            <CaptchaField />
            <button
              type="submit"
              className="text-foreground self-start text-sm underline underline-offset-2"
              disabled={challenge.resendsRemaining === 0}
            >
              {t('resend')}
            </button>
          </>
        )}

        {/* `AUTH-2`'s voice fallback — only ever on a deliberate press, which
            is why it is a second button rather than an automatic retry. */}
        {challenge.voiceAvailable && secondsLeft === 0 ? (
          <button
            type="submit"
            name="channel"
            value="voice"
            className="text-foreground self-start text-sm underline underline-offset-2"
          >
            Call me with the code instead
          </button>
        ) : null}
      </form>

      <button
        type="button"
        className="text-foreground self-start text-sm underline underline-offset-2"
        onClick={() => setDismissed(latest)}
      >
        {t('changeNumber')}
      </button>
    </div>
  );
}

/**
 * Counts a resend window down to zero.
 *
 * One interval that clears itself, so a component that unmounts mid-countdown
 * does not leave a timer writing to dead state.
 */
function useResendCountdown(initial: number): number {
  /*
   * Counted from a **deadline**, not by decrementing a counter.
   *
   * Two reasons. A decrementing counter needs `setSeconds(initial)` when the
   * window changes, which is the cascading `setState`-in-an-effect the lint
   * rule is about; and it drifts, because a tab that is backgrounded stops
   * receiving its interval and resumes from where it left off — showing "12s"
   * a minute after the code actually became resendable.
   */
  /*
   * State is `{ window, remaining }` so a **new** window resets the count
   * during render rather than through an effect.
   *
   * `setRemaining(initial)` inside the effect would be the cascading render
   * React's `set-state-in-effect` rule is about: a second render for a value
   * already known during the first. Comparing the stored window to the incoming
   * one derives the same answer with no extra pass.
   */
  const [counted, setCounted] = useState({ window: initial, remaining: initial });
  const remaining = counted.window === initial ? counted.remaining : initial;

  useEffect(() => {
    if (initial <= 0) return;

    /*
     * The deadline is computed **inside the effect**: `Date.now()` is impure,
     * and reading it during render gives a value that changes on every
     * re-render (React's `purity` rule).
     *
     * Counting to a deadline rather than decrementing also survives a
     * backgrounded tab, which stops receiving intervals and would otherwise
     * resume showing "12s" a minute after the code became resendable.
     */
    const deadline = Date.now() + initial * 1000;

    const timer = setInterval(() => {
      setCounted({
        window: initial,
        remaining: Math.max(0, Math.ceil((deadline - Date.now()) / 1000)),
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [initial]);

  return remaining;
}
