'use client';

/**
 * The two-step sign-in form.
 *
 * ## Two `useActionState` hooks, not one
 *
 * Password and second factor are different actions with different inputs and
 * different failure modes — a wrong password and a wrong TOTP code are not the
 * same event, and the API counts them separately (five MFA attempts end the
 * pending login). Sharing one state would mean a reducer deciding which of two
 * shapes it was holding, which is the sort of thing that ends with a stale
 * `mfaToken` being submitted.
 *
 * The challenge is remembered from whichever hook produced it: the password
 * step's success can *be* a challenge, so its result is what decides which form
 * renders.
 *
 * ## The navigation is the action's, not this component's
 *
 * `signInAction` calls `redirect()` on success, so this form has no router and
 * no effect. P31 tried it the other way — returned the landing path and let the
 * client `router.replace` it — and produced a **blank page**: `/login` is in the
 * `(auth)` route group and the picker is in `(dashboard)`, and a client-side
 * transition between two groups at the same level left the old tree hidden and
 * the new one empty, with no error anywhere. Not repeated here.
 *
 * What the action still returns is the *challenge*, because that is a state
 * this form renders rather than a place to go.
 */

import { useActionState } from 'react';
import type { MfaChallengeResponse } from '@jeiger/contracts';
import { Button, Input, Select } from '@jeiger/ui';

import { useTranslations } from 'next-intl';

import { signInAction, verifyMfaAction, type SignInOutcome } from '@/actions/session.actions';
import type { ActionResult } from '@/actions/action-result';
import { FormMessage } from '@/components/form-message';

export function SignInForm({
  next,
  email,
  csrfField,
}: {
  readonly next: string | undefined;
  /** Prefilled when `/signup` found the address already registered (TASK-198); never from a URL. */
  readonly email?: string | undefined;
  /** Rendered on the server — see `login/page.tsx`. */
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('auth');
  const [passwordState, passwordAction, passwordPending] = useActionState<
    ActionResult<SignInOutcome> | undefined,
    FormData
  >(signInAction, undefined);

  const [mfaState, mfaAction, mfaPending] = useActionState<
    ActionResult<SignInOutcome> | undefined,
    FormData
  >(verifyMfaAction, undefined);

  /*
   * Derived during render rather than held in state. The password step's only
   * success *is* the challenge, so which form to draw is a function of what the
   * action returned and there is nothing to remember.
   */
  const challenge = passwordState?.ok === true ? passwordState.data.challenge : undefined;

  if (challenge !== undefined) {
    return (
      <form action={mfaAction} className="space-y-4" noValidate>
        {csrfField}
        <input type="hidden" name="mfaToken" value={challenge.mfaToken} />
        <input type="hidden" name="next" value={next ?? ''} />

        <p className="text-sm text-foreground-muted">{t('mfaSubtitle')}</p>

        <Select
          name="method"
          label="Method"
          defaultValue="totp"
          options={methodOptions(challenge)}
        />

        <Input
          name="code"
          label={t('mfaCode')}
          autoComplete="one-time-code"
          inputMode="numeric"
          mono
          required
          error={fieldError(mfaState, 'code')}
        />

        <FormMessage state={mfaState} />

        <Button type="submit" fullWidth loading={mfaPending}>
          {t('mfaSubmit')}
        </Button>
      </form>
    );
  }

  return (
    <form action={passwordAction} className="space-y-4" noValidate>
      {csrfField}
      <input type="hidden" name="next" value={next ?? ''} />

      <Input
        name="email"
        type="email"
        label={t('email')}
        autoComplete="username"
        required
        defaultValue={email}
        error={fieldError(passwordState, 'email')}
      />
      <Input
        name="password"
        type="password"
        label={t('password')}
        autoComplete="current-password"
        required
        error={fieldError(passwordState, 'password')}
      />

      <FormMessage state={passwordState} />

      <Button type="submit" fullWidth loading={passwordPending}>
        {t('submit')}
      </Button>
    </form>
  );
}

/**
 * The methods this account can actually answer with.
 *
 * `challenge.methods` never names individual passkeys — that would list the
 * user's devices to whoever holds the password — and a passkey assertion needs
 * the WebAuthn browser API, which this form does not implement. So a passkey-
 * only account is told to use a recovery code, which is the honest fallback and
 * the reason recovery codes exist.
 */
function methodOptions(
  challenge: MfaChallengeResponse,
): readonly { value: string; label: string }[] {
  const options: { value: string; label: string }[] = [];
  if (challenge.methods.includes('totp')) {
    options.push({ value: 'totp', label: 'Authenticator app' });
  }
  options.push({ value: 'recovery_code', label: 'Recovery code' });
  return options;
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
