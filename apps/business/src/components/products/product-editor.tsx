'use client';

/**
 * The product editor (`BIZ-3`, feature map §7's "Products catalog").
 *
 * ## One form for content, three buttons for the rest
 *
 * The API splits a product's writes four ways — content, status, featured, and
 * archive — because they are four different decisions with four different
 * gates. This form is the content half; the status and featured controls live
 * beside it and post on their own.
 *
 * ## The price is a decimal here and minor units on the wire
 *
 * People type `12.50`. `toMinorUnits` multiplies and rounds **once**, in
 * `product-form.ts`, and everything downstream is an integer — CLAUDE.md's
 * prohibition on float money, kept by having exactly one conversion.
 *
 * ## Images are ids collected by the uploader
 *
 * Each upload goes through `POST /api/media` first, which validates the magic
 * bytes and strips EXIF; what this form submits is the list of ids, in the
 * order they will appear.
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import { STOCK_STATUSES, type Category } from '@jeiger/contracts';
import { Button, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { createProductAction, saveProductAction } from '@/actions/product.actions';
import { FormMessage } from '@/components/form-message';
import { MediaUploader } from '@/components/media/media-uploader';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';
import {
  fromMinorUnits,
  productCategoryOptions,
  productControlsWithErrors,
  type ProductControl,
} from '@/lib/product-form';
import type { ProductView } from '@/lib/server/products';

export function ProductEditor({
  businessId,
  product,
  categories,
  csrfField,
}: {
  readonly businessId: string;
  /** Absent when creating. The two differ in one route and one hidden field. */
  readonly product?: ProductView;
  readonly categories: readonly Category[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('products');
  const tApp = useTranslations('app');

  const [state, action, pending] = useActionState<
    ActionResult<{ productId: string }> | undefined,
    FormData
  >(product === undefined ? createProductAction : saveProductAction, IDLE);

  const [images, setImages] = useState<readonly string[]>(product?.images ?? []);

  // Each box a refusal names gets its own sentence; the line by the button
  // then says to look at them rather than repeating the API's "Validation
  // failed". A refusal naming no box keeps its own message (a blocked link, a
  // name already in use).
  const flagged =
    state === undefined || state.ok ? [] : productControlsWithErrors(state.fieldErrors);
  const errorFor = (control: ProductControl): string | undefined =>
    flagged.includes(control) ? t(`errors.${control}`) : undefined;
  const shown =
    state !== undefined && !state.ok && flagged.length > 0
      ? { ...state, message: t('errors.summary') }
      : state;
  const describe = (control: ProductControl) =>
    errorFor(control) === undefined
      ? {}
      : { 'aria-invalid': true, 'aria-describedby': `product-${control}-error` };
  const boxError = (control: ProductControl): React.JSX.Element | null => {
    const message = errorFor(control);
    return message === undefined ? null : (
      <span id={`product-${control}-error`} role="alert" className="type-caption text-danger">
        {message}
      </span>
    );
  };

  return (
    // `onSubmit` rather than `action` alone: React 19 resets a `<form action>`
    // once the action settles, a refusal included, which emptied every box the
    // merchant had typed (prod, 2026-12-04). `action` stays for no script.
    <form action={action} onSubmit={submitWithoutReset(action)} className="space-y-4">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      {product === undefined ? null : <input type="hidden" name="productId" value={product.id} />}

      <Input
        name="name"
        label={t('name')}
        required
        defaultValue={product?.name ?? ''}
        error={errorFor('name')}
      />

      <label className="block space-y-1.5">
        <span className="type-label block">{t('description')}</span>
        <textarea
          name="description"
          rows={4}
          defaultValue={product?.description ?? ''}
          className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground"
          {...describe('description')}
        />
      </label>
      {boxError('description')}

      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          name="price"
          label={t('price')}
          mono
          inputMode="decimal"
          defaultValue={fromMinorUnits(product?.priceMinor ?? null)}
          error={errorFor('price')}
        />
        <Input
          name="currency"
          label={t('currency')}
          mono
          maxLength={3}
          defaultValue={product?.currency ?? ''}
          error={errorFor('currency')}
        />
      </div>

      <Select
        name="categoryId"
        label={t('category')}
        defaultValue={product?.categoryId ?? ''}
        hint={t('categoryHint')}
        options={productCategoryOptions(categories, product?.categoryId ?? null, (name) =>
          t('categoryTooBroad', { name }),
        )}
        {...describe('categoryId')}
      />
      {boxError('categoryId')}

      <Input
        name="tags"
        label={t('tags')}
        hint={t('tagsHint')}
        defaultValue={(product?.tags ?? []).join(', ')}
        error={errorFor('tags')}
      />

      <Select
        name="stockStatus"
        label={t('stock')}
        defaultValue={product?.stockStatus ?? 'in_stock'}
        options={STOCK_STATUSES.map((value) => ({
          value,
          label: t(`stockStatuses.${value}`),
        }))}
        {...describe('stockStatus')}
      />
      {boxError('stockStatus')}

      <Input
        name="url"
        label={t('url')}
        type="url"
        defaultValue={product?.url ?? ''}
        error={errorFor('url')}
      />

      {/*
       * The uploader exists only once the product does.
       *
       * A product's media is owned by `(product, id)` — `assertImagesOwned`
       * refuses anything else — so on the create screen there is no id to own
       * an image and an uploader would be a control whose every use is refused.
       * `createProductAction` redirects here, which is where photos are added.
       */}
      {product === undefined ? null : (
        <div className="space-y-2">
          <MediaUploader
            ownerType="product"
            ownerId={product.id}
            label={t('images')}
            onUploaded={(media) => setImages((current) => [...current, media.id])}
          />
          {images.map((id) => (
            <input key={id} type="hidden" name="images" value={id} />
          ))}
          {images.length === 0 ? null : (
            <p className="text-sm text-foreground-muted">{images.length}</p>
          )}
          {boxError('images')}
        </div>
      )}

      <FormMessage state={shown} success={tApp('saved')} />
      <Button type="submit" loading={pending}>
        {product === undefined ? t('new') : tApp('save')}
      </Button>
    </form>
  );
}
