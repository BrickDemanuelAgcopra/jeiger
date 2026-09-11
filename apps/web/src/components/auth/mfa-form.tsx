'use client';

/**
 * The second-factor step (`AUTH-5`).
 *
 * ## There is no session yet, and that is the whole design
 *
 * `MfaChallengeResponseSchema`'s own header: a login that needs a second factor
 * "answers with a *challenge* and no tokens at all. There is no access token,
 * no refresh token and no `user_sessions` row until the factor is proved, which
 * is the difference between two-factor authentication and a screen a client can
 * skip." This component holds the `mfaToken` in React state and submits it with
 * the code; nothing is persisted anywhere until the API answers with a session.
 *
 * ## Which methods are offered comes from the challenge
 *
 * `methods` tells the client which inputs to draw — and it names
 * `recovery_code` deliberately, so somebody who has lost their phone can see
 * the field exists. It never names *which* passkeys, because that would list
 * the user's devices to whoever holds the password.
 *
 * ## `attemptsRemaining` is shown, not hidden
 *
 * Somebody typing a code from a drifting clock deserves to know they have two
 * tries left before the challenge dies and they start over. It is not a
 * disclosure: the attacker holding a valid password already knows a limit
 * exists the moment they hit it.
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Input } from '@jeiger/ui';
import type { MfaChallengeResponse } from '@jeiger/contracts';

import { verifyMfaAction } from '@/actions/auth.actions';
import type { ActionResult } from '@/actions/action-result';
import type { Viewer } from '@/lib/viewer';
import { CsrfField, errorFor, FormError, SubmitButton } from '@/components/forms/form-parts';
import { PasskeyButton } from '@/components/auth/passkey-button';

export interface MfaFormProps {
  readonly csrf: string;
  readonly challenge: MfaChallengeResponse;
  readonly next?: string | undefined;
}

export function MfaForm({ csrf, challenge, next }: MfaFormProps): React.JSX.Element {
  const t = useTranslations('auth.mfa');
  const [method, setMethod] = useState<'totp' | 'recovery_code'>(
    challenge.methods.includes('totp') ? 'totp' : 'recovery_code',
  );

  const [result, formAction] = useActionState<ActionResult<{ user: Viewer }> | undefined, FormData>(
    verifyMfaAction,
    undefined,
  );

  const canRecover = challenge.methods.includes('recovery_code');
  const canPasskey = challenge.methods.includes('passkey');

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-heading-md">{t('title')}</h1>
        <p className="text-sm text-foreground-muted">{t('subtitle')}</p>
      </div>

      <form action={formAction} className="flex flex-col gap-4" noValidate>
        <CsrfField token={csrf} />
        {/* In a hidden field rather than a cookie or the URL: it is a
            single-purpose credential that should live exactly as long as this
            form does. */}
        <input type="hidden" name="mfaToken" value={challenge.mfaToken} />
        <input type="hidden" name="method" value={method} />
        {next === undefined ? null : <input type="hidden" name="next" value={next} />}

        <FormError result={result} />

        <Input
          label={t('codeLabel')}
          name="code"
          // `text` with a numeric hint rather than `type="number"`: a recovery
          // code is not numeric, and a number input strips leading zeros from a
          // TOTP code.
          inputMode={method === 'totp' ? 'numeric' : 'text'}
          autoComplete="one-time-code"
          mono
          required
          hint={method === 'totp' ? t('codeHint') : t('recoveryHint')}
          error={errorFor(result, 'code')}
        />

        <p className="text-sm text-foreground-muted" aria-live="polite">
          {challenge.attemptsRemaining} attempts remaining
        </p>

        <SubmitButton pendingLabel={t('verifying')}>{t('verify')}</SubmitButton>
      </form>

      <div className="flex flex-col gap-2 text-sm">
        {canRecover && method === 'totp' ? (
          <button
            type="button"
            className="text-foreground self-start underline underline-offset-2"
            onClick={() => setMethod('recovery_code')}
          >
            {t('recoveryHint')}
          </button>
        ) : null}
        {canPasskey ? <PasskeyButton mfaToken={challenge.mfaToken} next={next} /> : null}
      </div>
    </div>
  );
}
