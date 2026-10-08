'use client';

/**
 * The White-label brands section's controls (TASK-107f · `MON-4`).
 *
 * Every form is dispatched from `onSubmit` inside a transition (P88e), so a
 * refused request keeps what somebody typed. A box is read with the same
 * contracts rule the action re-reads it with — the hostname schema, the theme
 * key's own catalogue schema (`brandThemeValueOf`), the feature-set write —
 * and a box the rule refuses is said on the box **before any request**.
 * Refusals are worded from `brands.refusals.*` by code (`brandRefusalKey`); a
 * code without wording keeps the API's own sentence. Success redirects, so the
 * only answer drawn here is a refusal.
 */

import { useActionState, useId, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import {
  BrandDomainInputSchema,
  brandThemeTextOf,
  brandThemeValueOf,
  type BrandOperatorSetting,
  type BrandSetting,
} from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  claimBrandDomain,
  removeBrandDomain,
  resetBrandSetting,
  saveBrandFeatures,
  saveBrandSetting,
  verifyBrandDomain,
} from '@/actions/brands.actions';
import {
  DOMAIN_FIELD,
  FEATURE_FIELD,
  THEME_FIELDS,
  THEME_SEGMENTS,
  brandRefusalKey,
  themeProblemMessage,
} from '@/lib/brands-view';

type State = ActionResult<never> | undefined;

const NO_EXTRA: Readonly<Record<string, string>> = {};
type Action = (previous: State, form: FormData) => Promise<ActionResult<never>>;

const TEXTAREA =
  'rounded-md border border-border bg-surface px-3 py-2 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function useSubmit(
  action: Action,
  check?: (form: FormData) => string | null,
): {
  readonly state: State;
  readonly pending: boolean;
  /** What the box's own rule said, before any request; cleared on the next press. */
  readonly local: string | null;
  readonly onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
} {
  const [state, dispatch] = useActionState<State, FormData>(action, IDLE);
  const [pending, start] = useTransition();
  const [local, setLocal] = useState<string | null>(null);
  return {
    state,
    pending,
    local,
    onSubmit: (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const problem = check?.(data) ?? null;
      setLocal(problem);
      if (problem !== null) return;
      start(() => dispatch(data));
    },
  };
}

export function BrandRefusal({
  state,
  testId,
}: {
  readonly state: ActionResult<unknown> | undefined;
  readonly testId: string;
}): React.JSX.Element | null {
  const t = useTranslations();
  if (state === undefined || state.ok) return null;
  const key = brandRefusalKey(state.code);
  return (
    <p role="alert" className="text-sm text-danger" data-testid={testId} data-code={state.code}>
      {key !== undefined && t.has(key) ? t(key) : state.message}
    </p>
  );
}

function Hidden({
  businessId,
  brandId,
  csrfField,
  extra = NO_EXTRA,
}: {
  readonly businessId: string;
  readonly brandId: string;
  readonly csrfField: React.ReactNode;
  readonly extra?: Readonly<Record<string, string>>;
}): React.JSX.Element {
  return (
    <>
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="brandId" value={brandId} />
      {Object.entries(extra).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
    </>
  );
}

/* ------------------------------------------------------------------ domains */

/** Claim a hostname: refused on its box when it is not one, before any request. */
export function DomainClaimForm({
  businessId,
  brandId,
  csrfField,
}: {
  readonly businessId: string;
  readonly brandId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('brands.domains');
  const { state, pending, local, onSubmit } = useSubmit(claimBrandDomain, (form) =>
    BrandDomainInputSchema.safeParse({ hostname: String(form.get(DOMAIN_FIELD) ?? '').trim() })
      .success
      ? null
      : t('invalid'),
  );
  return (
    <form
      onSubmit={onSubmit}
      aria-label={t('claim')}
      className="flex flex-col gap-3"
      data-testid="brand-domain-claim"
      noValidate
    >
      <Hidden businessId={businessId} brandId={brandId} csrfField={csrfField} />
      <Input
        label={t('hostname')}
        name={DOMAIN_FIELD}
        hint={t('hostnameHint')}
        maxLength={253}
        autoComplete="off"
        spellCheck={false}
        {...(local === null ? {} : { error: local })}
        data-testid="brand-domain-hostname"
      />
      <div>
        <Button type="submit" loading={pending} data-testid="brand-domain-claim-submit">
          {t('claimButton')}
        </Button>
      </div>
      <BrandRefusal state={state} testId="brand-domain-claim-refusal" />
    </form>
  );
}

/** Verify (a pending domain only) and Remove, for one domain. */
export function DomainControls({
  businessId,
  brandId,
  domainId,
  hostname,
  verifiable,
  csrfField,
}: {
  readonly businessId: string;
  readonly brandId: string;
  readonly domainId: string;
  readonly hostname: string;
  readonly verifiable: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('brands.domains');
  const verify = useSubmit(verifyBrandDomain);
  const remove = useSubmit(removeBrandDomain);
  const hidden = { domainId };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {verifiable ? (
          <form onSubmit={verify.onSubmit} aria-label={t('verifyLabel', { hostname })}>
            <Hidden
              businessId={businessId}
              brandId={brandId}
              csrfField={csrfField}
              extra={hidden}
            />
            <Button
              type="submit"
              size="sm"
              loading={verify.pending}
              data-testid={`brand-domain-verify-${domainId}`}
            >
              {t('verify')}
            </Button>
          </form>
        ) : null}
        <form onSubmit={remove.onSubmit} aria-label={t('removeLabel', { hostname })}>
          <Hidden businessId={businessId} brandId={brandId} csrfField={csrfField} extra={hidden} />
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            loading={remove.pending}
            data-testid={`brand-domain-remove-${domainId}`}
          >
            {t('remove')}
          </Button>
        </form>
      </div>
      <BrandRefusal state={verify.state} testId={`brand-domain-verify-refusal-${domainId}`} />
      <BrandRefusal state={remove.state} testId={`brand-domain-remove-refusal-${domainId}`} />
    </div>
  );
}

/* -------------------------------------------------------------------- theme */

/**
 * One theme setting: its box (colours one `token = #rrggbb` a line), Save, and
 * Put back while the brand has its own value. The box shows the brand's own
 * value, or the core's while it has none.
 */
export function ThemeSettingForm({
  businessId,
  brandId,
  setting,
  csrfField,
}: {
  readonly businessId: string;
  readonly brandId: string;
  readonly setting: BrandSetting;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('brands.theme');
  const ids = useId();
  const key: BrandOperatorSetting = setting.key;
  const segment = THEME_SEGMENTS[key];
  const save = useSubmit(saveBrandSetting, (form) => {
    const read = brandThemeValueOf(key, String(form.get(THEME_FIELDS.value) ?? ''));
    if (read.ok) return null;
    const problem = themeProblemMessage(key, read.problem);
    return t(`problems.${problem.key}`, problem.values);
  });
  const reset = useSubmit(resetBrandSetting);
  const label = t(`settings.${segment}.label`);
  const text = brandThemeTextOf(key, setting.value);
  const hintId = `${ids}-hint`;
  const errorId = `${ids}-error`;
  return (
    <div className="flex flex-col gap-2" data-testid={`brand-theme-${segment}`}>
      <form
        onSubmit={save.onSubmit}
        aria-label={t('formLabel', { setting: label })}
        className="flex flex-col gap-2"
        noValidate
      >
        <Hidden
          businessId={businessId}
          brandId={brandId}
          csrfField={csrfField}
          extra={{ [THEME_FIELDS.key]: key }}
        />
        <label htmlFor={`${ids}-value`} className="text-sm font-medium">
          {label}
        </label>
        {key === 'site.brand_colors' ? (
          <textarea
            id={`${ids}-value`}
            name={THEME_FIELDS.value}
            rows={4}
            defaultValue={text}
            spellCheck={false}
            aria-describedby={save.local === null ? hintId : `${hintId} ${errorId}`}
            aria-invalid={save.local === null ? undefined : true}
            className={TEXTAREA}
            data-testid={`brand-theme-value-${segment}`}
          />
        ) : (
          <input
            id={`${ids}-value`}
            name={THEME_FIELDS.value}
            type="text"
            defaultValue={text}
            spellCheck={false}
            aria-describedby={save.local === null ? hintId : `${hintId} ${errorId}`}
            aria-invalid={save.local === null ? undefined : true}
            className="h-10 rounded-md border border-border bg-surface px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-testid={`brand-theme-value-${segment}`}
          />
        )}
        <p id={hintId} className="text-xs text-foreground-muted">
          {t(`settings.${segment}.hint`)} {setting.overridden ? t('own') : t('inherited')}
        </p>
        {save.local === null ? null : (
          <p
            id={errorId}
            role="alert"
            className="text-sm text-danger"
            data-testid={`brand-theme-problem-${segment}`}
          >
            {save.local}
          </p>
        )}
        <div>
          <Button
            type="submit"
            size="sm"
            loading={save.pending}
            data-testid={`brand-theme-save-${segment}`}
          >
            {t('save')}
          </Button>
        </div>
        <BrandRefusal state={save.state} testId={`brand-theme-refusal-${segment}`} />
      </form>
      {setting.overridden ? (
        <form onSubmit={reset.onSubmit} aria-label={t('resetLabel', { setting: label })}>
          <Hidden
            businessId={businessId}
            brandId={brandId}
            csrfField={csrfField}
            extra={{ [THEME_FIELDS.key]: key }}
          />
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            loading={reset.pending}
            data-testid={`brand-theme-reset-${segment}`}
          >
            {t('reset')}
          </Button>
          <BrandRefusal state={reset.state} testId={`brand-theme-reset-refusal-${segment}`} />
        </form>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ features */

/**
 * The feature set: a box per catalogued flag, ticked when it is off on this
 * storefront. A feature set only subtracts (PRD §12 q1175): ticking nothing
 * leaves the storefront with exactly what JEIGER has switched on.
 */
export function FeatureSetForm({
  businessId,
  brandId,
  flags,
  disabled,
  csrfField,
}: {
  readonly businessId: string;
  readonly brandId: string;
  readonly flags: readonly { readonly key: string; readonly description: string }[];
  readonly disabled: readonly string[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('brands.features');
  const { state, pending, onSubmit } = useSubmit(saveBrandFeatures);
  return (
    <form
      onSubmit={onSubmit}
      aria-label={t('formLabel')}
      className="flex flex-col gap-3"
      data-testid="brand-features"
    >
      <Hidden businessId={businessId} brandId={brandId} csrfField={csrfField} />
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">{t('legend')}</legend>
        <ul className="grid gap-2 md:grid-cols-2">
          {flags.map((flag) => (
            <li key={flag.key} className="grid gap-0.5 text-sm">
              <label className="flex items-center gap-2 font-mono">
                <input
                  type="checkbox"
                  name={FEATURE_FIELD}
                  value={flag.key}
                  defaultChecked={disabled.includes(flag.key)}
                  aria-describedby={`brand-feature-${brandId}-${flag.key}`}
                  data-testid={`brand-feature-${flag.key}`}
                />
                {flag.key}
              </label>
              <span
                id={`brand-feature-${brandId}-${flag.key}`}
                className="pl-6 text-foreground-muted"
              >
                {flag.description}
              </span>
            </li>
          ))}
        </ul>
      </fieldset>
      <div>
        <Button type="submit" loading={pending} data-testid="brand-features-save">
          {t('save')}
        </Button>
      </div>
      <BrandRefusal state={state} testId="brand-features-refusal" />
    </form>
  );
}
