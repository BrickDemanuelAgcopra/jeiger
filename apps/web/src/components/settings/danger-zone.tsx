'use client';

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import { storeManageUrl, type BillingStore } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { deleteAccount, requestImmediateErasure } from '@/actions/account.actions';
import { CsrfField, FormError, errorFor } from '@/components/forms/form-parts';

export interface DangerZoneProps {
  readonly csrf: string;
  /** Whether this account already has a password to re-enter. */
  readonly hasPassword: boolean;
  /**
   * The app stores still billing this account (`storesStillBilling`, PRD §12
   * q498); `null` when the subscriptions could not be read, which says the
   * general sentence rather than claiming there is nothing to cancel.
   */
  readonly stores: readonly BillingStore[] | null;
}

/**
 * Deleting an account, and the way back — `AUTH-6`, feature map §1.
 *
 * ## The banner is what this screen is for
 *
 * `DELETE /me/account` answers `restoreUntil`, an **absolute** instant rather
 * than a number of days, so the countdown cannot disagree with the server by
 * however far this clock has drifted. That date is the whole promise the
 * deletion email makes, and it is shown here the moment the deletion goes
 * through — before any navigation, because the session has just ended and the
 * next page will render signed out.
 *
 * ## Immediate erasure is a second decision, deliberately
 *
 * It only appears *after* the account is deleted, because the API refuses it on
 * an account that is not — "the window is the safety net, and removing it is a
 * second, separate decision". Offering both buttons at once would make the
 * safety net a checkbox.
 *
 * ## The password is re-entered, where there is one
 *
 * Not because the session is in doubt: after 28 days nobody can undo this, and
 * a borrowed unlocked laptop must not be enough. An account with no password —
 * social-only — is not asked for one it does not have.
 */
export function DangerZone({ csrf, hasPassword, stores }: DangerZoneProps): React.JSX.Element {
  const t = useTranslations('settings.danger');
  const [deletion, deleteAction, deleting] = useActionState(deleteAccount, undefined);
  const [erasure, eraseAction, erasing] = useActionState(requestImmediateErasure, undefined);

  if (deletion?.ok === true) {
    return (
      <div className="flex flex-col gap-4">
        {/*
          A polite live region rather than `role="alert"`: this is the outcome of
          something the person just did, not an interruption, and it is already
          the only thing on the screen.

          `aria-live` directly rather than `role="status"` because the block
          holds a heading — `<output>`, which is what `role="status"` should be
          written as, is phrasing content and an `<h2>` inside one is not.
        */}
        <div aria-live="polite" className="rounded-lg border border-warning bg-warning-soft p-4">
          <h2 className="type-h3 text-foreground">{t('scheduledHeading')}</h2>
          <p className="type-body-sm text-foreground">
            {t('scheduledBody', { date: formatDate(deletion.data.restoreUntil) })}
          </p>
          <p className="type-body-sm text-foreground-muted">
            {t('scheduledSessions', { count: deletion.data.sessionsRevoked })}
          </p>
          <StoreNotice stores={stores} />
        </div>

        {erasure?.ok === true ? (
          <output className="type-body-sm text-foreground-muted">{t('erasureRequested')}</output>
        ) : (
          <form action={eraseAction} className={glassPanel('flex flex-col gap-2 p-5 sm:p-6')}>
            <CsrfField token={csrf} />
            <p className="type-body-sm text-foreground-muted">{t('eraseNowHint')}</p>
            <FormError result={erasure} />
            <Button type="submit" variant="danger" disabled={erasing}>
              {erasing ? t('erasing') : t('eraseNow')}
            </Button>
          </form>
        )}
      </div>
    );
  }

  return (
    <form action={deleteAction} className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}>
      <CsrfField token={csrf} />

      <p className="type-body-sm text-foreground-muted">{t('explain')}</p>

      <StoreNotice stores={stores} />

      {hasPassword ? (
        <Input
          name="password"
          type="password"
          label={t('password')}
          autoComplete="current-password"
          required
          {...(errorFor(deletion, 'password') === undefined
            ? {}
            : { error: errorFor(deletion, 'password') })}
        />
      ) : null}

      <Input name="reason" label={t('reason')} hint={t('reasonHint')} />

      <FormError result={deletion} />

      <Button type="submit" variant="danger" disabled={deleting}>
        {deleting ? t('deleting') : t('delete')}
      </Button>
    </form>
  );
}

/**
 * PRD §12 q498 — JEIGER cannot end an App Store or Google Play subscription:
 * erasure removes the account's record of it and the store keeps charging.
 * Said before the deletion and again on its confirmation, with each store's
 * own manage link; nothing at all for an account no store bills.
 */
function StoreNotice({
  stores,
}: {
  readonly stores: readonly BillingStore[] | null;
}): React.JSX.Element | null {
  const t = useTranslations('settings.danger.store');
  if (stores !== null && stores.length === 0) return null;
  return (
    <div className="flex flex-col gap-1" data-testid="danger-store-notice">
      <p className="type-body-sm font-semibold text-foreground">
        {stores === null ? t('unknown') : t('billing')}
      </p>
      <ul className="flex flex-col gap-1">
        {(stores ?? (['apple', 'google'] as const)).map((store) => (
          <li key={store}>
            <a
              href={storeManageUrl(store)}
              target="_blank"
              rel="noopener noreferrer"
              className="type-body-sm underline underline-offset-2"
            >
              {t(`manage.${store}`)}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The restore deadline, in the reader's own locale. */
function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}
