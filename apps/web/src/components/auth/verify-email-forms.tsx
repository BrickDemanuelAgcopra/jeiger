'use client';

/**
 * Confirming an address with the emailed code (`AUTH-3`, TASK-306, PRD §12
 * q1509), signed in and signed out.
 *
 * ## Signed in is the usual one
 *
 * Registering signs the visitor in, so the page they land on knows the address,
 * asks only for the code, and moves on by itself the moment it is right.
 *
 * ## The page never waits on something that already happened
 *
 * The address can be confirmed elsewhere: a second tab, or a link mailed before
 * codes replaced them, opened on a phone. {@link VerifyEmailWatcher} asks the
 * server again when the tab is returned to and every few seconds while it is on
 * screen, and the page itself redirects once the account is confirmed.
 *
 * ## Signed out, it gives nothing away
 *
 * The address is asked for, and no answer says whether it has an account: the
 * copy is conditional and every refused code reads the same.
 */

import { useActionState, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Input } from '@jeiger/ui';

import {
  confirmEmailSignedOutAction,
  confirmMyEmailAction,
  resendMyVerificationAction,
  resendVerificationAction,
} from '@/actions/auth.actions';
import type { ActionResult } from '@/actions/action-result';
import { CodeInput } from '@/components/auth/code-input';
import { useResendCountdown } from '@/components/auth/use-resend-countdown';
import {
  CsrfField,
  errorFor,
  FormError,
  FormSuccess,
  SubmitButton,
} from '@/components/forms/form-parts';

type Result = ActionResult<null> | undefined;

/** How often a page left on screen asks whether the address was confirmed elsewhere. */
const WATCH_MS = 10_000;

const REFUSALS = ['invalid', 'expired', 'attempts_exhausted'] as const;

export function VerifyEmailForm({
  csrf,
  codeLength,
  resendCooldownSeconds,
  next,
}: {
  readonly csrf: string;
  readonly codeLength: number;
  readonly resendCooldownSeconds: number;
  /** Already validated by the page; absent for the default destination. */
  readonly next?: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('auth.verifyEmail');
  const [result, confirm] = useActionState<Result, FormData>(confirmMyEmailAction, undefined);

  return (
    <div className="flex flex-col gap-5">
      <form action={confirm} className="flex flex-col gap-4" noValidate>
        <CsrfField token={csrf} />
        {next === undefined ? null : <input type="hidden" name="next" value={next} />}
        <CodeInput
          name="code"
          label={t('codeLabel')}
          length={codeLength}
          attempt={result}
          error={useRefusal(result)}
        />
        <SubmitButton pendingLabel={t('confirming')}>{t('confirm')}</SubmitButton>
      </form>

      <ResendCode csrf={csrf} cooldownSeconds={resendCooldownSeconds} />
      <VerifyEmailWatcher />
    </div>
  );
}

/** A refused code in the reader's language; anything unexpected as one sentence. */
function useRefusal(result: Result): string | undefined {
  const t = useTranslations('auth.verifyEmail.refused');
  if (result === undefined || result.ok) return undefined;
  const reason = REFUSALS.find((candidate) => candidate === result.code);
  if (reason !== undefined) return t(reason);
  // A stale form or a lapsed session says what to do about it itself.
  return result.code === 'forbidden' || result.code === 'unauthenticated'
    ? result.message
    : t('failed');
}

function ResendCode({
  csrf,
  cooldownSeconds,
}: {
  readonly csrf: string;
  readonly cooldownSeconds: number;
}): React.JSX.Element {
  const t = useTranslations('auth.verifyEmail');
  const [result, resend] = useActionState<Result, FormData>(resendMyVerificationAction, undefined);

  // Each answer starts a new wait, even one as long as the last.
  const [round, setRound] = useState<{ readonly result: Result; readonly number: number }>({
    result,
    number: 0,
  });
  if (round.result !== result) setRound({ result, number: round.number + 1 });

  const refusedFor =
    result?.ok === false && result.code === 'cooldown'
      ? Number(result.details?.['retryAfterSeconds'] ?? cooldownSeconds)
      : undefined;

  return (
    <form action={resend} className="flex flex-col gap-2">
      <CsrfField token={csrf} />
      {refusedFor === undefined ? <FormError result={result} /> : null}
      {result?.ok === true ? <FormSuccess>{t('resent')}</FormSuccess> : null}
      <p className="text-sm text-foreground-muted">{t('noCode')}</p>
      <ResendButton
        key={round.number}
        seconds={
          result?.ok === false && refusedFor === undefined ? 0 : (refusedFor ?? cooldownSeconds)
        }
      />
    </form>
  );
}

function ResendButton({ seconds }: { readonly seconds: number }): React.JSX.Element {
  const t = useTranslations('auth.verifyEmail');
  const left = useResendCountdown(seconds);

  return left > 0 ? (
    <p className="text-sm text-foreground-muted" data-slot="resend-wait">
      {left > 90
        ? t('resendInMinutes', { minutes: Math.ceil(left / 60) })
        : t('resendIn', { seconds: left })}
    </p>
  ) : (
    <SubmitButton pendingLabel={t('resending')}>{t('resend')}</SubmitButton>
  );
}

/**
 * Asks whether the address was confirmed elsewhere, and re-reads the page only
 * then; the server redirects it.
 *
 * A plain request rather than `router.refresh()` each time: a refresh cut short
 * by somebody leaving makes Next load this page again instead, which pulled
 * them back from wherever they were going.
 */
export function VerifyEmailWatcher(): null {
  const router = useRouter();

  useEffect(() => {
    const stop = new AbortController();
    const { signal } = stop;

    const look = async (): Promise<void> => {
      if (document.visibilityState !== 'visible') return;
      if (await confirmedElsewhere(signal)) {
        stop.abort();
        clearInterval(timer);
        router.refresh();
      }
    };
    const timer = setInterval(() => void look(), WATCH_MS);
    document.addEventListener('visibilitychange', () => void look(), { signal });
    globalThis.addEventListener('focus', () => void look(), { signal });
    return () => {
      stop.abort();
      clearInterval(timer);
    };
  }, [router]);

  return null;
}

async function confirmedElsewhere(signal: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch('/api/account/email-verified', { signal, cache: 'no-store' });
    if (!response.ok) return false;
    const { verified } = (await response.json()) as { verified?: unknown };
    // Two asks can be in the air; the first to hear "yes" stops the other.
    return verified === true && !signal.aborted;
  } catch {
    // Offline, or the page is being left. Asked again next time.
    return false;
  }
}

export function VerifyEmailSignedOut({ csrf }: { readonly csrf: string }): React.JSX.Element {
  const t = useTranslations('auth.verifyEmail');
  const tf = useTranslations('auth.fields');
  const [email, setEmail] = useState('');
  /** The send somebody backed out of to type another address. */
  const [dismissed, setDismissed] = useState<Result>(undefined);
  const [sent, send] = useActionState<Result, FormData>(resendVerificationAction, undefined);
  const [result, confirm] = useActionState<Result, FormData>(
    confirmEmailSignedOutAction,
    undefined,
  );

  if (sent?.ok !== true || sent === dismissed) {
    return (
      <form action={send} className="flex flex-col gap-4" noValidate>
        <p className="text-sm">{t('enterAddress')}</p>
        <CsrfField token={csrf} />
        <FormError result={sent} />
        <Input
          label={tf('email')}
          name="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={errorFor(sent, 'email')}
        />
        <SubmitButton pendingLabel={t('resending')}>{t('sendCode')}</SubmitButton>
      </form>
    );
  }

  return (
    <form action={confirm} className="flex flex-col gap-4" noValidate>
      <p className="text-sm">{t('enterCode', { email })}</p>
      <CsrfField token={csrf} />
      <input type="hidden" name="email" value={email} />
      {/* One plain field: how many digits a code has is not told to a stranger's
          page, so there are no boxes to draw. */}
      <Input
        label={t('codeLabel')}
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        mono
        required
        error={
          result?.ok === false
            ? result.code === 'invalid'
              ? t('refused.signedOut')
              : t('refused.failed')
            : undefined
        }
      />
      <SubmitButton pendingLabel={t('confirming')}>{t('confirm')}</SubmitButton>
      <button
        type="button"
        className="self-start text-sm text-foreground underline underline-offset-2"
        onClick={() => setDismissed(sent)}
      >
        {t('otherAddress')}
      </button>
    </form>
  );
}
