'use client';

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';

import { glassPanel } from '@/lib/glass';
import { requestEmailChange, sendPasswordReset } from '@/actions/account.actions';
import { CsrfField, FormError, errorFor } from '@/components/forms/form-parts';

export interface AccountIdentifiersProps {
  readonly csrf: string;
  /**
   * Whether this account has a password to re-enter.
   *
   * Derived from whether it holds any credential at all — a social-only account
   * has none, and demanding one it does not have would lock it out of its own
   * settings screen.
   */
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
 *
 * ## The current address and number are not shown, because nothing serves them
 *
 * There is no `GET /me` on the identity module: `AuthenticatedUser` carries
 * `email` and `phone`, but the only route that answers it is the login
 * response, and the session cookies hold tokens rather than a copy of it.
 * Calling `POST /auth/refresh` to find out would rotate the refresh token on
 * every page view, and a refresh token presented twice revokes the whole
 * family — so that is not a read, it is a way to sign somebody out.
 *
 * Both forms work without it: a change of address is proved by a link to the
 * new address and a reset is sent to whatever the account holds. What is lost
 * is only the confirmation of what is set today, which the screen says plainly
 * rather than leaving blank. Recorded in PRD §12.
 */
export function AccountIdentifiers({
  csrf,
  hasPassword,
}: AccountIdentifiersProps): React.JSX.Element {
  const t = useTranslations('settings.account');
  const [change, changeAction, changing] = useActionState(requestEmailChange, undefined);
  const [reset, resetAction, resetting] = useActionState(sendPasswordReset, undefined);

  return (
    <div className="flex flex-col gap-8">
      <section
        aria-labelledby="email-heading"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="email-heading" className="type-h3">
          {t('emailHeading')}
        </h2>

        <p className="type-body-sm text-foreground-muted">{t('currentHidden')}</p>

        {change?.ok === true ? (
          <output className="type-body-sm text-success">
            {t('emailSent', { expires: formatWhen(change.data.expiresAt) })}
          </output>
        ) : (
          <form action={changeAction} className="flex flex-col gap-3">
            <CsrfField token={csrf} />

            <Input
              name="email"
              type="email"
              label={t('newEmail')}
              hint={t('newEmailHint')}
              // A new address is typed, never autofilled: the browser offers
              // whatever address it saved last, which may be another account's
              // (the owner, 2026-11-01).
              autoComplete="off"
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

      <section
        aria-labelledby="phone-heading"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="phone-heading" className="type-h3">
          {t('phoneHeading')}
        </h2>

        <p className="type-body-sm text-foreground-muted">{t('currentHidden')}</p>

        {/*
          `AUTH-2` makes a verified number the precondition for Date Mode, and
          the OTP flow that proves one already exists at `/register/phone`.
          Sending people there rather than rebuilding the five OTP limits and
          the voice fallback in a second place.
        */}
        <Button asChild variant="secondary" className="self-start">
          <a href="/register/phone">{t('changePhone')}</a>
        </Button>
      </section>

      <section
        aria-labelledby="password-heading"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="password-heading" className="type-h3">
          {t('passwordHeading')}
        </h2>

        {hasPassword ? null : (
          <p className="type-body-sm text-foreground-muted">{t('noPassword')}</p>
        )}

        {reset?.ok === true ? (
          <output className="type-body-sm text-success">{t('resetSent')}</output>
        ) : (
          <form action={resetAction} className="flex flex-col gap-3">
            <CsrfField token={csrf} />

            <p className="type-body-sm text-foreground-muted">{t('passwordHint')}</p>

            {/*
              The address is asked for rather than filled in, because this app
              does not know it (see the header). `POST /auth/password/forgot`
              answers the same way for every input, so a wrong one here reveals
              nothing and sends nothing.
            */}
            <Input
              name="email"
              type="email"
              label={t('resetEmail')}
              autoComplete="email"
              required
              {...(errorFor(reset, 'email') === undefined
                ? {}
                : { error: errorFor(reset, 'email') })}
            />

            <FormError result={reset} />

            <Button type="submit" variant="secondary" disabled={resetting} className="self-start">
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
