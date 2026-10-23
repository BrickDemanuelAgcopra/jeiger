'use client';

/**
 * Email registration (`AUTH-1`).
 *
 * The phone alternative is its own page rather than a tab here, because it is a
 * genuinely different flow — a two-step OTP exchange, not a single submit — and
 * collapsing them into one form would mean a form whose fields change meaning
 * halfway through. The link between them is the pair of buttons at the bottom.
 *
 * ## The password rule is not restated here
 *
 * `PasswordSchema` in `@jeiger/contracts` is what the API validates against and
 * what `registerAction` validates against; `security.password_min_length` is a
 * config row on top of it. A `minLength` attribute here would be a third copy
 * that goes stale the first time an administrator changes the row — so the
 * field states the *shape* in its hint and lets the server be the authority on
 * the number.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { Input } from '@jeiger/ui';

import { registerAction } from '@/actions/auth.actions';
import type { ActionResult } from '@/actions/action-result';
import type { Viewer } from '@/lib/viewer';
import { CaptchaField } from '@/components/auth/captcha-field';
import { CsrfField, errorFor, FormError, SubmitButton } from '@/components/forms/form-parts';

export function RegisterForm({
  csrf,
  next,
}: {
  readonly csrf: string;
  /** Already validated by the page (`safeReturnTo`); absent for the home page. */
  readonly next?: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('auth.register');
  const tf = useTranslations('auth.fields');
  const tSignIn = useTranslations('auth.signIn');

  const [result, formAction] = useActionState<ActionResult<{ user: Viewer }> | undefined, FormData>(
    registerAction,
    undefined,
  );

  return (
    <form action={formAction} className="flex flex-col gap-4" noValidate>
      <CsrfField token={csrf} />
      {next === undefined ? null : <input type="hidden" name="next" value={next} />}

      <FormError result={result} />

      <Input
        label={tf('displayName')}
        name="displayName"
        autoComplete="nickname"
        error={errorFor(result, 'displayName')}
      />

      <Input
        label={tf('email')}
        name="email"
        type="email"
        autoComplete="email"
        required
        error={errorFor(result, 'email')}
      />

      <Input
        label={tf('password')}
        name="password"
        type="password"
        autoComplete="new-password"
        required
        error={errorFor(result, 'password')}
      />

      {/* Renders nothing when `NEXT_PUBLIC_CAPTCHA_PROVIDER` is `none`, which
          is the documented escape hatch and the local-development default. */}
      <CaptchaField />

      <SubmitButton pendingLabel={t('submitting')}>{t('submit')}</SubmitButton>

      <p className="text-xs text-foreground-muted">{t('terms')}</p>

      <p className="text-sm">
        {t('haveAccount')}{' '}
        <Link
          href={next === undefined ? '/login' : `/login?next=${encodeURIComponent(next)}`}
          className="text-foreground underline underline-offset-2"
        >
          {tSignIn('submit')}
        </Link>
      </p>

      <Link href="/register/phone" className="text-foreground text-sm underline underline-offset-2">
        {t('withPhone')}
      </Link>
    </form>
  );
}
