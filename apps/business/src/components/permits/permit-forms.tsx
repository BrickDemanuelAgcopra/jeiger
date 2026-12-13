'use client';

/**
 * Permits on the dashboard — TASK-295 (`BIZ-12` D, PDD §8.15 D), patterned on
 * Shopee PH's Permit Management.
 *
 * - {@link ProductPermitsSection}: the product editor's Permits section. Every
 *   kind the product's type lists, Required or Optional, its status chip, number
 *   and expiry; a seller kind links to the business's Permits page, a product
 *   kind carries its own file form and Withdraw.
 * - {@link BusinessPermitsList} and {@link PermitFileForm}: the business's
 *   seller permits (FDA LTO, Mayor's permit).
 *
 * The file form dispatches from `onSubmit` in a transition so a refusal keeps
 * what was typed and the proofs uploaded (React resets a `<form action>` after
 * every answer); a success remounts its fields, emptying them for the next
 * permit. Proofs are photos or scans (`image/*`): the media pipeline takes no
 * PDF. They upload as private `permit` media owned by the business.
 */

import Link from 'next/link';
import { useActionState, useState, useTransition } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import {
  PERMIT_KIND_INFO,
  PERMIT_MAX_PROOFS,
  type Permit,
  type PermitKind,
  type PermitLevel,
  type ProductPermitState,
} from '@jeiger/contracts';
import { Badge, Button, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { filePermitAction, withdrawPermitAction } from '@/actions/permit.actions';
import { FormMessage } from '@/components/form-message';
import { MediaUploader } from '@/components/media/media-uploader';
import { EmptyNotice } from '@/components/panel';
import {
  PERMIT_PROOF_ACCEPT,
  permitBoxOf,
  permitChipOf,
  permitChipTone,
  permitWithdrawable,
} from '@/lib/permit-form';

/* ----------------------------------------------------------------- summary */

/** A permit's chip, number, expiry, rejection note and proofs. */
export function PermitSummary({
  permit,
  today,
}: {
  readonly permit: Permit | null;
  readonly today: string;
}): React.JSX.Element {
  const t = useTranslations('permits');
  const format = useFormatter();
  const chip = permitChipOf(permit, today);

  return (
    <div className="space-y-1 text-sm">
      <Badge size="sm" tone={permitChipTone(chip)} data-testid="permit-chip">
        {t(`chips.${chip}`)}
      </Badge>
      {permit === null ? null : (
        <>
          <p>
            <span className="font-mono">{permit.number}</span>
            {' · '}
            {t('expiresOnShort', {
              date: format.dateTime(new Date(`${permit.expiresOn}T00:00:00Z`), {
                dateStyle: 'medium',
                timeZone: 'UTC',
              }),
            })}
          </p>
          {permit.status === 'rejected' && permit.note !== null ? (
            <p className="text-danger">{t('rejectedBecause', { note: permit.note })}</p>
          ) : null}
          {(permit.proofUrls ?? []).length > 0 ? (
            <p className="flex flex-wrap gap-2">
              {(permit.proofUrls ?? []).map((url, index) => (
                <a
                  key={url}
                  href={url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="text-link underline underline-offset-2"
                >
                  {t('proofLink', { number: index + 1 })}
                </a>
              ))}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

/* -------------------------------------------------------------- file form */

export function PermitFileForm({
  businessId,
  level,
  productId,
  kinds,
  csrfField,
}: {
  readonly businessId: string;
  readonly level: PermitLevel;
  readonly productId?: string;
  /** One kind is a fixed hidden field; several are a choice. */
  readonly kinds: readonly PermitKind[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('permits');
  const [state, action, pending] = useActionState<
    ActionResult<{ permitId: string }> | undefined,
    FormData
  >(filePermitAction, IDLE);
  const [, startTransition] = useTransition();

  const submit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => action(data));
  };

  const errors = new Map<string, string>();
  if (state !== undefined && !state.ok) {
    for (const problem of state.fieldErrors) {
      const box = permitBoxOf(problem.path);
      if (!errors.has(box)) errors.set(box, problem.message);
    }
  }

  return (
    <form action={action} onSubmit={submit} className="space-y-3" data-testid="permit-file-form">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="level" value={level} />
      {productId === undefined ? null : <input type="hidden" name="productId" value={productId} />}
      <PermitFileFields
        key={state?.ok === true ? state.data.permitId : 'new'}
        businessId={businessId}
        kinds={kinds}
        errors={errors}
      />
      <FormMessage state={state} success={t('filed')} />
      <Button type="submit" size="sm" loading={pending}>
        {t('file')}
      </Button>
    </form>
  );
}

/** The boxes and the uploaded proofs; remounted after a successful filing. */
function PermitFileFields({
  businessId,
  kinds,
  errors,
}: {
  readonly businessId: string;
  readonly kinds: readonly PermitKind[];
  readonly errors: ReadonlyMap<string, string>;
}): React.JSX.Element {
  const t = useTranslations('permits');
  const [proofs, setProofs] = useState<readonly string[]>([]);
  const [first] = kinds;

  return (
    <>
      {kinds.length === 1 && first !== undefined ? (
        <input type="hidden" name="permitKind" value={first} />
      ) : (
        <Select
          name="permitKind"
          label={t('kind')}
          defaultValue={first}
          options={kinds.map((kind) => ({ value: kind, label: PERMIT_KIND_INFO[kind].label }))}
        />
      )}
      <Input
        name="number"
        label={t('number')}
        hint={t('numberHint')}
        mono
        required
        error={errors.get('number')}
      />
      <Input
        name="expiresOn"
        type="date"
        label={t('expiresOn')}
        hint={t('expiresOnHint')}
        required
        error={errors.get('expiresOn')}
      />
      {proofs.map((id) => (
        <input key={id} type="hidden" name="proofMediaIds" value={id} />
      ))}
      {proofs.length < PERMIT_MAX_PROOFS ? (
        <MediaUploader
          ownerType="permit"
          ownerId={businessId}
          label={t('proofs')}
          accept={PERMIT_PROOF_ACCEPT}
          onUploaded={(media) =>
            setProofs((current) =>
              current.length >= PERMIT_MAX_PROOFS ? current : [...current, media.id],
            )
          }
        />
      ) : null}
      <p className="text-sm text-foreground-muted" data-testid="permit-proofs">
        {proofs.length === 0
          ? t('proofsHint', { max: PERMIT_MAX_PROOFS })
          : t('proofsAdded', { count: proofs.length, max: PERMIT_MAX_PROOFS })}
      </p>
      {proofs.length > 0 ? (
        <Button type="button" size="sm" variant="ghost" onClick={() => setProofs([])}>
          {t('proofsClear')}
        </Button>
      ) : null}
      {errors.has('proofMediaIds') ? (
        <p role="alert" className="text-sm text-danger">
          {errors.get('proofMediaIds')}
        </p>
      ) : null}
    </>
  );
}

/* --------------------------------------------------------------- withdraw */

export function PermitWithdraw({
  businessId,
  level,
  productId,
  permitId,
  csrfField,
}: {
  readonly businessId: string;
  readonly level: PermitLevel;
  readonly productId?: string;
  readonly permitId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('permits');
  const [state, action, pending] = useActionState<
    ActionResult<{ unpublished: number }> | undefined,
    FormData
  >(withdrawPermitAction, IDLE);

  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="level" value={level} />
      <input type="hidden" name="permitId" value={permitId} />
      {productId === undefined ? null : <input type="hidden" name="productId" value={productId} />}
      <Button type="submit" size="sm" variant="ghost" loading={pending}>
        {t('withdraw')}
      </Button>
      <FormMessage
        state={state}
        success={state?.ok === true ? t('withdrawn', { count: state.data.unpublished }) : undefined}
      />
    </form>
  );
}

/* ---------------------------------------------------- the product section */

export function ProductPermitsSection({
  businessId,
  productId,
  state,
  today,
  sellerPermitsHref,
  csrfField,
}: {
  readonly businessId: string;
  readonly productId: string;
  readonly state: ProductPermitState;
  readonly today: string;
  readonly sellerPermitsHref: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('permits');

  if (state.requirements.length === 0) return <EmptyNotice>{t('noneForType')}</EmptyNotice>;

  return (
    <div className="space-y-4">
      {state.blocks.length > 0 ? (
        <output className="block text-sm text-danger" data-testid="permit-blocks">
          {t('blocks', {
            kinds: state.blocks.map((kind) => PERMIT_KIND_INFO[kind].label).join(', '),
          })}
        </output>
      ) : null}
      <ul className="divide-y divide-border">
        {state.requirements.map((requirement) => {
          const info = PERMIT_KIND_INFO[requirement.permitKind];
          return (
            <li
              key={requirement.permitKind}
              className="space-y-3 py-4"
              data-testid={`permit-${requirement.permitKind}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="type-h5">{info.label}</h3>
                <Badge size="sm" tone={requirement.required ? 'ember' : 'neutral'}>
                  {requirement.required ? t('required') : t('optional')}
                </Badge>
                <span className="text-sm text-foreground-muted">{info.issuer}</span>
              </div>
              <PermitSummary permit={requirement.permit} today={today} />
              {requirement.level === 'business' ? (
                <p className="text-sm">
                  {t('sellerLevel')}{' '}
                  <Link
                    href={sellerPermitsHref}
                    prefetch={false}
                    className="text-link underline underline-offset-2"
                  >
                    {t('sellerLevelLink')}
                  </Link>
                </p>
              ) : (
                <>
                  {requirement.permit !== null && permitWithdrawable(requirement.permit) ? (
                    <PermitWithdraw
                      businessId={businessId}
                      level="product"
                      productId={productId}
                      permitId={requirement.permit.id}
                      csrfField={csrfField}
                    />
                  ) : null}
                  <details>
                    <summary className="cursor-pointer text-sm">
                      {requirement.permit === null ? t('fileNew') : t('fileAgain')}
                    </summary>
                    <div className="pt-3">
                      <PermitFileForm
                        businessId={businessId}
                        level="product"
                        productId={productId}
                        kinds={[requirement.permitKind]}
                        csrfField={csrfField}
                      />
                    </div>
                  </details>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ------------------------------------------------- the business's permits */

export function BusinessPermitsList({
  businessId,
  permits,
  today,
  csrfField,
}: {
  readonly businessId: string;
  readonly permits: readonly Permit[];
  readonly today: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('permits');

  if (permits.length === 0) return <EmptyNotice>{t('empty')}</EmptyNotice>;

  return (
    <ul className="divide-y divide-border">
      {permits.map((permit) => (
        <li key={permit.id} className="space-y-2 py-3" data-testid={`seller-permit-${permit.id}`}>
          <h3 className="type-h5">{PERMIT_KIND_INFO[permit.permitKind].label}</h3>
          <PermitSummary permit={permit} today={today} />
          {permitWithdrawable(permit) ? (
            <PermitWithdraw
              businessId={businessId}
              level="business"
              permitId={permit.id}
              csrfField={csrfField}
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}
