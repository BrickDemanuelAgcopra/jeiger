'use client';

/**
 * Self check-in kiosks (P81b · `RST-1`; feature map §22 row 4, "Configure
 * kiosk").
 *
 * ## The token is shown exactly once, and this is that once
 *
 * The API stores only its SHA-256, so no route can ever show it again. The
 * create form therefore renders the value out of the action's own result
 * rather than from a list — and says plainly that it will not be shown again,
 * because a person who closes the panel before typing it into the tablet has
 * to create a second kiosk and revoke the first.
 *
 * It is kept in this component's state for exactly as long as the panel is on
 * screen: not in `localStorage` (a token, which CLAUDE.md forbids outright),
 * not in a query string, and not in a revalidated page.
 */

import { useActionState } from 'react';
import { type Kiosk, type KioskCreated } from '@jeiger/contracts';
import { Badge, Input } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { createKiosk, revokeKiosk } from '@/actions/kiosk.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { FormMessage } from '@/components/form-message';

export interface KiosksCopy {
  readonly name: string;
  readonly locale: string;
  readonly localeHint: string;
  readonly languages: string;
  readonly languagesHint: string;
  readonly create: string;
  readonly token: string;
  readonly tokenOnce: string;
  readonly revoke: string;
  readonly revoked: string;
  readonly active: string;
  readonly inactive: string;
  readonly lastSeen: string;
  readonly neverSeen: string;
  readonly kioskUrl: string;
  readonly kioskUrlHint: string;
}

export function CreateKioskForm({
  businessId,
  csrfField,
  copy,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
  readonly copy: KiosksCopy;
}): React.JSX.Element {
  const [state, action] = useActionState<ActionResult<KioskCreated> | undefined, FormData>(
    createKiosk,
    IDLE,
  );

  return (
    <form action={action} className="space-y-3" aria-label={copy.create}>
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />

      <div className="grid items-end gap-3 sm:grid-cols-4">
        <Input name="name" label={copy.name} data-testid="kiosk-name" />
        <Input
          name="locale"
          defaultValue="en"
          label={copy.locale}
          hint={copy.localeHint}
          data-testid="kiosk-locale"
        />
        <Input
          name="languages"
          label={copy.languages}
          hint={copy.languagesHint}
          data-testid="kiosk-other-languages"
        />
        <Submit data-testid="kiosk-create">{copy.create}</Submit>
      </div>

      <FormMessage state={state} />

      {state?.ok === true ? (
        <div
          className="space-y-2 rounded-md border border-warning bg-warning-soft p-4"
          data-testid="kiosk-token"
        >
          {/*
            `role="alert"` rather than a polite region: this value cannot be
            recovered, so a screen-reader user must hear it now rather than
            after whatever they are reading finishes.
          */}
          <p className="text-sm font-medium" role="alert">
            {copy.tokenOnce}
          </p>
          <Input
            readOnly
            value={state.data.token}
            label={copy.token}
            mono
            onFocus={(event) => event.currentTarget.select()}
            data-testid="kiosk-token-value"
          />
          <p className="text-sm text-foreground-muted">{copy.kioskUrlHint}</p>
        </div>
      ) : null}
    </form>
  );
}

export function KioskRow({
  businessId,
  kiosk,
  csrfField,
  copy,
  lastSeenLabel,
}: {
  readonly businessId: string;
  readonly kiosk: Kiosk;
  readonly csrfField: React.ReactNode;
  readonly copy: KiosksCopy;
  /** Already formatted in the venue's zone by the server. */
  readonly lastSeenLabel: string;
}): React.JSX.Element {
  return (
    <div className="space-y-2 py-3" data-testid="kiosk-row" data-kiosk-id={kiosk.id}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-medium">
          {kiosk.name}{' '}
          <span className="text-foreground-muted" data-testid="kiosk-row-languages">
            · {[kiosk.locale, ...kiosk.languages].join(', ')}
          </span>
        </p>
        <Badge tone={kiosk.active ? 'success' : 'neutral'} data-testid="kiosk-state">
          {kiosk.active ? copy.active : copy.inactive}
        </Badge>
      </div>

      <p className="text-sm text-foreground-muted">
        {copy.lastSeen}: {lastSeenLabel}
      </p>

      {kiosk.active ? (
        <ActionForm
          action={revokeKiosk}
          csrfField={csrfField}
          hidden={{ businessId, kioskId: kiosk.id }}
          success={copy.revoked}
          label={copy.revoke}
        >
          <Submit size="sm" variant="secondary" data-testid="kiosk-revoke">
            {copy.revoke}
          </Submit>
        </ActionForm>
      ) : null}
    </div>
  );
}
