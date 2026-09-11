'use client';

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';

import { requestEmailChange, sendPasswordReset } from '@/actions/account.actions';
import { CsrfField, FormError, errorFor } from '@/components/forms/form-parts';

export interface AccountIdentifiersProps {
  readonly csrf: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
  readonly phone: string | null;
  readonly phoneVerified: boolean;
  readonly hasPassword: boolean;
}

/**
 * What this account signs in with — `AUTH-2`, `AUTH-3`, feature map §1.
 *
 * ## The two identifiers are proved through the channel they are
 *
 * An address is proved by a link sent to it; a number by a code sent to it.
 * Neither is adopted before that, because the identifier *is* the way back into
 * the account and a typo'd one locks somebody out permanently.
 *
 * ## Asking never says whether the address is taken
 *
 * The API answers identically either way, and this screen shows the same
 * "check your inbox" either way. Reporting a conflict would turn a settings
 * page into an account-existence oracle for any address somebody types.
 *
 * ## Changing a password is a reset link, and that is the mechanism
 *
 * There is no signed-in "old password, new password" route — `AUTH-3` gives
 * password *reset*, the link ends every session when it is used, and that last
 * property is exactly what somebody who thinks their password is known needs.
 */
export function AccountIdentifiers({
  csrf,
  email,
  emailVerified,
  phone,
  phoneVerified,
  hasPassword,
}: AccountIdentifiersProps): React.JSX.Element {
  const t = useTranslations('settings.account');
  const [change, changeAction, changing] = useActionState(requestEmailChange, undefined);
  const [reset, resetAction, resetting] = useActionState(sendPasswordReset, undefined);

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="email-heading" className="flex flex-col gap-3">
        <h2 id="email-heading" className="type-h3">
          {t('emailHeading')}
        </h2>

        <p className="type-body-sm text-foreground-muted">
          {email ?? t('noEmail')}
          {email === null ? null : (
            <span className="ml-2">{emailVerified ? t('verified') : t('unverified')}</span>
          )}
        </p>

        {change?.ok === true ? (
          <p role="status" className="type-body-sm text-success">
            {t('emailSent', { expires: formatWhen(change.data.expiresAt) })}
          </p>
        ) : (
          <form action={changeAction} className="flex flex-col gap-3">
            <CsrfField token={csrf} />

            <Input
              name="email"
              type="email"
              label={t('newEmail')}
              hint={t('newEmailHint')}
              autoComplete="email"
              required
              {...(errorFor(change, 'email') === undefined
                ? {}
                : { error: errorFor(change, 'email') })}
            />

            {hasPassword ? (
              <Input
                name="password"
                type="password"
                label={t('confirmPassword')}
                autoComplete="current-password"
                required
                {...(errorFor(change, 'password') === undefined
                  ? {}
                  : { error: errorFor(change, 'password') })}
              />
            ) : null}

            <FormError result={change} />

            <Button type="submit" disabled={changing} className="self-start">
              {changing ? t('sending') : t('changeEmail')}
            </Button>
          </form>
        )}
      </section>

      <section aria-labelledby="phone-heading" className="flex flex-col gap-3">
        <h2 id="phone-heading" className="type-h3">
          {t('phoneHeading')}
        </h2>

        <p className="type-body-sm text-foreground-muted">
          {phone ?? t('noPhone')}
          {phone === null ? null : (
            <span className="ml-2">{phoneVerified ? t('verified') : t('unverified')}</span>
          )}
        </p>

        {/*
          `AUTH-2` makes a verified number the precondition for Date Mode, and
          the OTP flow that proves one already exists at `/register/phone`.
          Sending people there rather than rebuilding the five OTP limits and
          the voice fallback in a second place.
        */}
        <Button asChild variant="secondary" className="self-start">
          <a href="/register/phone">{phone === null ? t('addPhone') : t('changePhone')}</a>
        </Button>
      </section>

      <section aria-labelledby="password-heading" className="flex flex-col gap-3">
        <h2 id="password-heading" className="type-h3">
          {t('passwordHeading')}
        </h2>

        {hasPassword ? null : (
          <p className="type-body-sm text-foreground-muted">{t('noPassword')}</p>
        )}

        {reset?.ok === true ? (
          <p role="status" className="type-body-sm text-success">
            {t('resetSent')}
          </p>
        ) : (
          <form action={resetAction} className="flex flex-col gap-3">
            <CsrfField token={csrf} />
            <input type="hidden" name="email" value={email ?? ''} />

            <p className="type-body-sm text-foreground-muted">{t('passwordHint')}</p>
            <FormError result={reset} />

            <Button
              type="submit"
              variant="secondary"
              disabled={resetting || email === null}
              className="self-start"
            >
              {resetting ? t('sending') : t('sendReset')}
            </Button>
          </form>
        )}
      </section>
    </div>
  );
}

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}
