'use client';

/**
 * The affiliate sections' controls (TASK-106p · `MON-4`).
 *
 * Every form is dispatched from `onSubmit` inside a transition (P88e): a
 * refused application keeps the words somebody typed, where a `<form action>`
 * would reset them. Refusals are worded from `affiliate.refusals.*` by code
 * (`affiliateRefusalKey`), and a code without wording keeps the API's own
 * sentence.
 */

import { useActionState, useId, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import type { AffiliateTargetKind } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  applyForAffiliate,
  createAffiliateLink,
  disableAffiliateLink,
} from '@/actions/affiliate.actions';
import { APPLY_FIELDS, affiliateRefusalKey } from '@/lib/affiliate-view';

type State<T> = ActionResult<T> | undefined;

export function AffiliateRefusal({
  state,
  testId,
}: {
  readonly state: State<unknown>;
  readonly testId: string;
}): React.JSX.Element | null {
  const t = useTranslations();
  if (state === undefined || state.ok) return null;
  const key = affiliateRefusalKey(state.code);
  return (
    <p role="alert" className="text-sm text-danger" data-testid={testId} data-code={state.code}>
      {key !== undefined && t.has(key) ? t(key) : state.message}
    </p>
  );
}

function errorAt(state: State<unknown>, path: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((error) => error.path === path)?.message;
}

function useSubmit<T>(action: (previous: State<T>, form: FormData) => Promise<ActionResult<T>>): {
  readonly state: State<T>;
  readonly dispatch: (form: FormData) => void;
  readonly pending: boolean;
  readonly onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
} {
  const [state, dispatch] = useActionState<State<T>, FormData>(action, IDLE);
  const [pending, start] = useTransition();
  return {
    state,
    dispatch,
    pending,
    onSubmit: (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      start(() => dispatch(data));
    },
  };
}

/** Apply to the program: the name it will know the business by, where it is paid, its site. */
export function AffiliateApplyForm({
  businessId,
  defaultName,
  defaultCountry,
  csrfField,
}: {
  readonly businessId: string;
  readonly defaultName: string;
  /** The listing's country, where most partners are paid; the form may name another. */
  readonly defaultCountry: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('affiliate');
  const { state, dispatch, pending, onSubmit } = useSubmit(applyForAffiliate);
  return (
    <form
      action={dispatch}
      onSubmit={onSubmit}
      className="flex flex-col gap-4"
      data-testid="affiliate-apply-form"
      noValidate
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          name={APPLY_FIELDS.name}
          label={t('apply.name')}
          hint={t('apply.nameHint')}
          defaultValue={defaultName}
          maxLength={120}
          error={errorAt(state, APPLY_FIELDS.name)}
          data-testid="affiliate-apply-name"
        />
        <Input
          name={APPLY_FIELDS.country}
          label={t('apply.country')}
          hint={t('apply.countryHint')}
          defaultValue={defaultCountry}
          maxLength={2}
          autoCapitalize="characters"
          error={errorAt(state, APPLY_FIELDS.country)}
          mono
          data-testid="affiliate-apply-country"
        />
        <Input
          name={APPLY_FIELDS.website}
          label={t('apply.website')}
          hint={t('apply.websiteHint')}
          type="url"
          maxLength={500}
          error={errorAt(state, APPLY_FIELDS.website)}
          data-testid="affiliate-apply-website"
        />
      </div>
      <div>
        <Button type="submit" loading={pending} data-testid="affiliate-apply">
          {t('apply.submit')}
        </Button>
      </div>
      <AffiliateRefusal state={state} testId="affiliate-apply-refusal" />
    </form>
  );
}

/** One target's "make a link" form: an optional label and the button. */
export function AffiliateLinkForm({
  businessId,
  targetKind,
  targetId,
  targetName,
  csrfField,
}: {
  readonly businessId: string;
  readonly targetKind: AffiliateTargetKind;
  readonly targetId: string;
  readonly targetName: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('affiliate');
  const { state, dispatch, pending, onSubmit } = useSubmit(createAffiliateLink);
  return (
    <form
      action={dispatch}
      onSubmit={onSubmit}
      className="flex flex-col gap-1"
      aria-label={t('links.makeFor', { target: targetName })}
      noValidate
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="targetKind" value={targetKind} />
      <input type="hidden" name="targetId" value={targetId} />
      <div className="flex flex-wrap items-end gap-2">
        <Input
          name="label"
          label={t('links.label')}
          maxLength={80}
          error={errorAt(state, 'label')}
          data-testid={`link-label-${targetId}`}
        />
        <div>
          <Button type="submit" size="sm" loading={pending} data-testid={`make-link-${targetId}`}>
            {t('links.make')}
          </Button>
        </div>
      </div>
      <AffiliateRefusal state={state} testId={`make-link-refusal-${targetId}`} />
    </form>
  );
}

/**
 * A disabled link takes no more clicks and is not enabled again — a new link
 * is a new code — so the button asks to be ticked first.
 */
export function DisableLinkForm({
  businessId,
  linkId,
  code,
  csrfField,
}: {
  readonly businessId: string;
  readonly linkId: string;
  readonly code: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('affiliate');
  const ids = useId();
  const { state, dispatch, pending, onSubmit } = useSubmit(disableAffiliateLink);
  return (
    <form
      action={dispatch}
      onSubmit={onSubmit}
      className="flex flex-col gap-1"
      aria-label={t('links.disableFor', { code })}
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="linkId" value={linkId} />
      <div className="flex items-center gap-2 text-sm">
        <input
          id={`${ids}-confirm`}
          type="checkbox"
          required
          data-testid={`disable-confirm-${linkId}`}
        />
        <label htmlFor={`${ids}-confirm`}>{t('links.disableConfirm')}</label>
      </div>
      <div>
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          loading={pending}
          data-testid={`disable-${linkId}`}
        >
          {t('links.disable')}
        </Button>
      </div>
      <AffiliateRefusal state={state} testId={`disable-refusal-${linkId}`} />
    </form>
  );
}
