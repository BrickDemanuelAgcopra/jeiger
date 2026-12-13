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
 * ## Photos are not this form's
 *
 * They are `ProductPhotos`, beside it, saved on each upload (TASK-272).
 */

import { useActionState, useState, useTransition } from 'react';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { Category, ProductType } from '@jeiger/contracts';
import { Button, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  createProductAction,
  saveProductAction,
  saveProductImagesAction,
} from '@/actions/product.actions';
import { CategorySearchSelect } from '@/components/category-search-select';
import { FormMessage } from '@/components/form-message';
import { ProductServiceTermsFields } from '@/components/products/product-service-terms-fields';
import { ProductSpecFields } from '@/components/products/product-spec-fields';
import { ProductUnitPricingFields } from '@/components/products/product-unit-pricing-fields';
import {
  ProductVariantFields,
  type VariantPhotoChoice,
} from '@/components/products/product-variant-fields';
import { StagedPhotos, type StagedPhoto } from '@/components/products/staged-photos';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';
import { uploadMedia } from '@/lib/client/upload-media';
import { businessPath } from '@/lib/routes';
import {
  fromMinorUnits,
  productCategoryOptions,
  productControlsWithErrors,
  productTypesForCategory,
  specErrorsOf,
  stockStatusChoices,
  stockVocabularyForCategory,
  type ProductControl,
} from '@/lib/product-form';
import type { ProductView } from '@/lib/server/products';

const NO_PHOTOS: readonly VariantPhotoChoice[] = [];

export function ProductEditor({
  businessId,
  product,
  categories,
  productTypes,
  variantPhotos = NO_PHOTOS,
  csrfField,
}: {
  readonly businessId: string;
  /** Absent when creating. The two differ in one route and one hidden field. */
  readonly product?: ProductView;
  readonly categories: readonly Category[];
  /**
   * TASK-292: every active product type; the box offers the category's. Absent
   * when the read failed: no box is drawn, so a save leaves the type alone.
   */
  readonly productTypes?: readonly ProductType[];
  /** TASK-294: the product's photos, offered for a variant option or combination. */
  readonly variantPhotos?: readonly VariantPhotoChoice[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('products');
  const tApp = useTranslations('app');
  // The stock box follows the category: a court is Open or Fully booked, a
  // jar of honey In stock or Out of stock (TASK-275).
  const [categoryId, setCategoryId] = useState(product?.categoryId ?? '');
  // TASK-296: the type as chosen (the type box clears one the category no
  // longer offers); a service asks a duration and a price type instead of a
  // unit price, and is booked rather than stocked.
  const [typeId, setTypeId] = useState(product?.productTypeId ?? '');
  const chosenType =
    productTypes === undefined
      ? undefined
      : productTypesForCategory(productTypes, categories, categoryId).find(
          (type) => type.id === typeId,
        );
  const isService = chosenType?.kind === 'service';
  const vocabulary = stockVocabularyForCategory(categories, categoryId, chosenType?.kind);
  const stock = stockStatusChoices(vocabulary, product?.stockStatus ?? null);
  // TASK-293: the unit price preview reads the price and currency as typed.
  const [priceText, setPriceText] = useState(fromMinorUnits(product?.priceMinor ?? null));
  const [currencyText, setCurrencyText] = useState(product?.currency ?? '');

  const [actionState, action, actionPending] = useActionState<
    ActionResult<{ productId: string }> | undefined,
    FormData
  >(product === undefined ? createProductAction : saveProductAction, IDLE);

  // Photos chosen before the product exists (TASK-276): created first, then
  // uploaded against the new id, then saved as its photos, then opened.
  const router = useRouter();
  const [staged, setStaged] = useState<StagedPhoto[]>([]);
  const [stagedResult, setStagedResult] = useState<ActionResult<{ productId: string }> | undefined>(
    undefined,
  );
  const [uploading, setUploading] = useState<{ done: number; total: number } | undefined>(
    undefined,
  );
  const [stagedPending, startStaged] = useTransition();
  const pending = actionPending || stagedPending;
  const state = stagedResult ?? actionState;

  const createWithPhotos = (data: FormData): void => {
    data.set('photosStaged', '1');
    const photos = staged;
    startStaged(async () => {
      const created = await createProductAction(undefined, data);
      if (!created.ok) {
        setStagedResult(created);
        return;
      }
      const { productId } = created.data;
      setUploading({ done: 0, total: photos.length });
      const ids: string[] = [];
      for (const [index, photo] of photos.entries()) {
        // oxlint-disable-next-line no-await-in-loop -- one at a time, in the order chosen: the first is the card's photo.
        const outcome = await uploadMedia(photo.file, 'product', productId);
        if (outcome.ok) ids.push(outcome.payload.id);
        setUploading({ done: index + 1, total: photos.length });
      }
      let saved = 0;
      if (ids.length > 0) {
        const images = new FormData();
        for (const [key, value] of data) images.append(key, value);
        images.set('productId', productId);
        for (const id of ids) images.append('images', id);
        const result = await saveProductImagesAction(undefined, images);
        if (result.ok) saved = ids.length;
      }
      const target = businessPath(businessId, `products/${productId}`);
      router.push((saved < photos.length ? `${target}?photos=failed` : target) as Route);
    });
  };

  // Each box a refusal names gets its own sentence; the line by the button
  // then says to look at them rather than repeating the API's "Validation
  // failed". A refusal naming no box keeps its own message (a blocked link, a
  // name already in use).
  const flagged =
    state === undefined || state.ok ? [] : productControlsWithErrors(state.fieldErrors);
  const errorFor = (control: ProductControl): string | undefined =>
    flagged.includes(control) ? t(`errors.${control}`) : undefined;
  // TASK-292: a refused specification is named under its own field.
  const specErrors = new Map(
    [...specErrorsOf(state === undefined || state.ok ? [] : state.fieldErrors)].map(
      ([key, kind]) => [
        key,
        kind === 'required' ? t('errors.specRequired') : t('errors.specInvalid'),
      ],
    ),
  );
  // TASK-296: publishing a service without its duration names that box.
  const serviceRequired =
    state !== undefined &&
    !state.ok &&
    state.fieldErrors.some((error) => error.code === 'service_terms_required');
  const shown =
    state !== undefined && !state.ok && (flagged.length > 0 || specErrors.size > 0)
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
    <form
      action={action}
      onSubmit={(event) => {
        setStagedResult(undefined);
        if (product === undefined && staged.length > 0) {
          event.preventDefault();
          createWithPhotos(new FormData(event.currentTarget));
          return;
        }
        submitWithoutReset(action)(event);
      }}
      className="space-y-4"
    >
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
          onChange={(event) => setPriceText(event.target.value)}
          error={errorFor('price')}
        />
        <Input
          name="currency"
          label={t('currency')}
          mono
          maxLength={3}
          defaultValue={product?.currency ?? ''}
          onChange={(event) => setCurrencyText(event.target.value)}
          error={errorFor('currency')}
        />
      </div>

      {/* TASK-296: a service has no unit price; it has a duration and a price type. */}
      {isService ? (
        <ProductServiceTermsFields
          saved={product?.serviceTerms ?? null}
          priceText={priceText}
          currencyText={currencyText}
          error={serviceRequired ? t('errors.serviceTermsRequired') : errorFor('serviceTerms')}
        />
      ) : (
        <ProductUnitPricingFields
          saved={product?.unitPricing ?? null}
          priceText={priceText}
          currencyText={currencyText}
          error={errorFor('unitPricing')}
        />
      )}

      <CategorySearchSelect
        key={product?.categoryId ?? ''}
        name="categoryId"
        label={t('category')}
        defaultValue={product?.categoryId ?? ''}
        hint={t('categoryHint')}
        searchLabel={t('categorySearch')}
        searchPlaceholder={t('categorySearchPlaceholder')}
        matches={(count) => t('categoryMatches', { count })}
        onChosen={setCategoryId}
        options={productCategoryOptions(categories, product?.categoryId ?? null, (name) =>
          t('categoryTooBroad', { name }),
        )}
        {...describe('categoryId')}
      />
      {boxError('categoryId')}

      {productTypes === undefined ? null : (
        <ProductSpecFields
          types={productTypes}
          categories={categories}
          categoryId={categoryId}
          savedTypeId={product?.productTypeId ?? null}
          savedSpecs={product?.specs ?? []}
          typeError={errorFor('productTypeId')}
          specErrors={specErrors}
          onTypeChosen={setTypeId}
        />
      )}

      <ProductVariantFields
        savedAxes={product?.variantAxes ?? []}
        savedVariants={product?.variants ?? []}
        suggestedAxes={
          productTypes?.find((type) => type.id === (product?.productTypeId ?? null))
            ?.suggestedAxes ?? []
        }
        photos={variantPhotos}
        stockOptions={stock.options}
        stockDefault={stock.selected}
        error={errorFor('variantAxes') ?? errorFor('variants')}
      />

      <Input
        name="tags"
        label={t('tags')}
        hint={t('tagsHint')}
        defaultValue={(product?.tags ?? []).join(', ')}
        error={errorFor('tags')}
      />

      <Select
        // Remounted when the vocabulary changes, so it opens on the carried
        // status rather than on whatever the previous list had selected.
        key={vocabulary}
        name="stockStatus"
        label={vocabulary === 'booking' ? t('availability') : t('stock')}
        {...(vocabulary === 'booking'
          ? { hint: isService ? t('availabilityHintService') : t('availabilityHint') }
          : {})}
        defaultValue={stock.selected}
        options={stock.options.map((value) => ({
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
       * Photos are not part of this form (TASK-272). They are their own panel
       * (`ProductPhotos`), saved the moment one is added, because a photo that
       * waited for this Save was lost to a Publish pressed first. With no
       * `images` field here, `parseProductForm` leaves the list untouched.
       */}

      {product === undefined ? (
        <StagedPhotos photos={staged} onChange={setStaged} disabled={pending} />
      ) : null}

      {uploading === undefined ? null : (
        <output aria-live="polite" className="block text-sm text-foreground-muted">
          {t('stagedPhotosUploading', { done: uploading.done, total: uploading.total })}
        </output>
      )}

      <FormMessage state={shown} success={tApp('saved')} />
      <Button type="submit" loading={pending}>
        {product === undefined ? t('new') : tApp('save')}
      </Button>
    </form>
  );
}
