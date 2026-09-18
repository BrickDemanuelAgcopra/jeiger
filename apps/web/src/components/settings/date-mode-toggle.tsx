'use client';

/**
 * The Date Mode toggle (feature map §1, "Modes: Date Mode on/off").
 *
 * ## The precondition is shown, not discovered
 *
 * `GET /me/mode/dating` carries `canEnable` and `blockedReason` precisely "so a
 * settings screen can say 'add a phone number to turn this on' without a failed
 * request first". The control renders disabled with that explanation and a link
 * to the number form, rather than letting somebody press it and read a 403.
 *
 * ## And the consequences come from the same place the server enforces them
 *
 * `offEffects` is the `dating.mode_off_effects` config row — the *same* row the
 * API acts on when the mode goes off. Listing the effects from a hard-coded
 * string here would be a description that silently stops matching what happens.
 *
 * ## A form, so it works without JavaScript
 *
 * `<form action={setDatingModeAction}>` with a checkbox. With scripting on, the
 * switch submits on change and the result renders in place; with scripting off,
 * the submit button is the control. That matters more here than on most
 * screens: this is a privacy setting, and a privacy setting that needs
 * JavaScript to turn *off* is one somebody cannot turn off.
 */

import { useActionState, useRef } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { Button, Switch } from '@jeiger/ui';
import { VERIFICATION_DEEP_LINK, type DatingModeResponse } from '@jeiger/contracts';

import { setDatingModeAction } from '@/actions/mode.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField, FormError } from '@/components/forms/form-parts';

export interface DateModeToggleProps {
  readonly csrf: string;
  readonly initial: DatingModeResponse;
}

export function DateModeToggle({ csrf, initial }: DateModeToggleProps): React.JSX.Element {
  const t = useTranslations('settings.dateMode');

  const [result, formAction] = useActionState<
    ActionResult<DatingModeResponse> | undefined,
    FormData
  >(setDatingModeAction, undefined);

  /*
   * Radix renders the switch as a `<button>` with a hidden input beside it, so
   * `event.currentTarget.form` is not the enclosing form — a ref is. The hidden
   * input is what makes the value post at all, which is why the no-JavaScript
   * path below works.
   */
  const form = useRef<HTMLFormElement>(null);

  // The action's answer wins once there is one; until then the server-rendered
  // read is the truth. No optimistic state: a toggle that flipped and then
  // flipped back would read as a bug rather than as a refusal.
  const current = result?.ok === true ? result.data : initial;

  return (
    <section className="flex flex-col gap-3" aria-labelledby="date-mode-heading">
      <div>
        <h2 id="date-mode-heading" className="type-h3">
          {t('title')}
        </h2>
        <p className="text-sm text-foreground-muted">{t('description')}</p>
      </div>

      <FormError result={result} />

      <form ref={form} action={formAction} className="flex flex-col gap-3">
        <CsrfField token={csrf} />

        <Switch
          name="enabled"
          defaultChecked={current.enabled}
          disabled={!current.canEnable && !current.enabled}
          label={current.enabled ? t('enabled') : t('disabled')}
          /*
           * Submits on change when scripting is on. `requestSubmit` rather than
           * `submit` so the form's action handler runs and validation is not
           * bypassed. Deferred a tick because Radix updates its hidden input
           * after this callback, and submitting first would post the old value.
           */
          onCheckedChange={() => {
            queueMicrotask(() => form.current?.requestSubmit());
          }}
        />

        {current.blockedReason === 'phone_unverified' && !current.enabled ? (
          <p className="text-sm text-foreground-muted">
            {t('needsPhone')}{' '}
            <Link href="/settings/phone" className="text-foreground underline underline-offset-2">
              {t('addPhone')}
            </Link>
          </p>
        ) : null}

        {current.blockedReason === 'selfie_unverified' && !current.enabled ? (
          // P70 · `VER-1`: where the region makes photo verification Date
          // Mode's precondition (`photo_verification_required`).
          <p className="text-sm text-foreground-muted" data-testid="needs-selfie">
            {t('needsSelfie')}{' '}
            <Link
              href={VERIFICATION_DEEP_LINK}
              className="text-foreground underline underline-offset-2"
            >
              {t('verify')}
            </Link>
          </p>
        ) : null}

        {/* The no-JavaScript control. Harmless when scripting is on, because
            the change handler has already submitted. */}
        <noscript>
          <Button type="submit">{t('saving')}</Button>
        </noscript>
      </form>

      {current.enabled ? (
        <div className="rounded-md border border-border bg-surface-muted p-3">
          <h3 className="text-sm font-semibold">{t('effectsTitle')}</h3>
          <p className="text-sm text-foreground-muted">{t('effect')}</p>
        </div>
      ) : null}
    </section>
  );
}
