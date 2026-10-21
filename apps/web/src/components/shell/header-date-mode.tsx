'use client';

/**
 * The header's Date Mode switch (TASK-117c · feature map §1 "Modes: Date Mode
 * on/off", §5) — the design's UV-toned `Switch` beside the notifications.
 *
 * It posts the same Server Action the settings screen does
 * (`setDatingModeAction`), so the CSRF check, the auth check and the API's
 * precondition all apply unchanged; this is a second door, not a second rule.
 *
 * ## Controlled, so a refusal does not leave it lying
 *
 * The switch shows the server's answer and nothing else: it flips when the
 * action succeeds. Radix's own hidden input would post the switch's *current*
 * value, so the requested value goes in a hidden input of our own instead.
 * A refusal leaves the switch where it was and says why in a live region.
 *
 * ## A precondition is a link, not a dead control
 *
 * When `canEnable` is false and the mode is off, the switch would only be a
 * disabled control with no room in a header to explain itself. Settings has
 * that explanation (`DateModeToggle`), so the header links there.
 *
 * Below `sm` there is no room for a labelled switch at all; the account menu's
 * Settings link reaches the same toggle. And without JavaScript the settings
 * screen's form is the way in — its `<noscript>` submit button is the reason it
 * exists.
 */

import { useActionState, useRef } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { Switch, buttonVariants, cn } from '@jeiger/ui';
import type { DatingModeResponse } from '@jeiger/contracts';

import { setDatingModeAction } from '@/actions/mode.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField } from '@/components/forms/form-parts';

export interface HeaderDateModeProps {
  readonly csrf: string;
  readonly initial: DatingModeResponse;
}

export function HeaderDateMode({ csrf, initial }: HeaderDateModeProps): React.JSX.Element {
  const t = useTranslations('nav');
  const [result, formAction, pending] = useActionState<
    ActionResult<DatingModeResponse> | undefined,
    FormData
  >(setDatingModeAction, undefined);
  const form = useRef<HTMLFormElement>(null);
  const requested = useRef<HTMLInputElement>(null);

  const current = result?.ok === true ? result.data : initial;

  if (!current.canEnable && !current.enabled) {
    return (
      <Link
        href="/settings"
        className={cn(
          buttonVariants({ variant: 'ghost', size: 'sm' }),
          'hidden text-foreground-muted hover:text-foreground sm:inline-flex',
        )}
        data-testid="header-date-mode-setup"
      >
        {t('dateModeSetUp')}
      </Link>
    );
  }

  return (
    <form ref={form} action={formAction} className="hidden sm:block" data-testid="header-date-mode">
      <CsrfField token={csrf} />
      <input ref={requested} type="hidden" name="enabled" defaultValue="" />
      <Switch
        tone="uv"
        label={t('dateMode')}
        checked={current.enabled}
        disabled={pending}
        onCheckedChange={(next) => {
          if (requested.current !== null) requested.current.value = next ? 'on' : '';
          form.current?.requestSubmit();
        }}
      />
      <output className="sr-only">{result?.ok === false ? result.message : ''}</output>
    </form>
  );
}
