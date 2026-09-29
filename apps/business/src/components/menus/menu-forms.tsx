'use client';

/**
 * The menu manager's forms (P98b · `RST-3`; feature map §22 row 5).
 *
 * Each is one Server Action's form, and every one **dispatches from
 * `onSubmit` in a transition** ({@link KeptForm}): React 19 resets a
 * `<form action>` once the action settles, a refusal included (P88e), and a
 * refusal is expected here — the Restaurant Suite off in this market, a
 * dietary mark nobody catalogued, a price the reader cannot read, the plan
 * that does not sell Menu Vision. A dish typed in full must survive "try
 * again". `action` stays for a browser with no JavaScript.
 *
 * A field error is drawn on the control whose name matches the API's path
 * (`priceMinor` under the Price box), and every form is drawn whatever the
 * plan says — the write answers (P81b).
 */

import { useActionState, useEffect, useId, useRef, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import type { FieldError, MenuDraft, MenuImport, MenuItem, OrderingMode } from '@jeiger/contracts';
import { Button, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  applyMenuImport,
  archiveItem,
  archiveMenu,
  archiveSection,
  createItem,
  createMenu,
  createSection,
  discardMenuImport,
  linkOrdering,
  saveItem,
  saveMenu,
  saveSection,
  startMenuImport,
  unlinkOrdering,
} from '@/actions/menu.actions';
import type { ConsoleAction } from '@/components/action-form';
import { FormMessage } from '@/components/form-message';
import { MediaUploader } from '@/components/media/media-uploader';
import { PhotoChecklist, PhotoPicker, type PhotoOption } from '@/components/page/page-fields';
import { DRAFT_FIELDS, draftErrorPlace, priceInputOf } from '@/lib/menus';

/** A catalogued dietary mark, as the page read it. */
export interface DietaryOption {
  readonly key: string;
  readonly label: string;
}

function errorOf(state: ActionResult<unknown> | undefined, path: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((error) => error.path === path)?.message;
}

/** A labelled textarea; `@jeiger/ui` has none (the listing editor's reasoning). */
function TextArea({
  name,
  label,
  defaultValue,
  maxLength = 1_000,
  rows = 2,
  error,
  testId,
}: {
  readonly name: string;
  readonly label: string;
  readonly defaultValue?: string | null;
  readonly maxLength?: number;
  readonly rows?: number;
  readonly error?: string;
  readonly testId?: string;
}): React.JSX.Element {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="type-label block">
        {label}
      </label>
      <textarea
        id={id}
        name={name}
        rows={rows}
        maxLength={maxLength}
        defaultValue={defaultValue ?? ''}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={error === undefined ? undefined : `${id}-error`}
        className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground"
        data-testid={testId}
      />
      {error === undefined ? null : (
        <p id={`${id}-error`} role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** A native checkbox with its label beside it (the photo checklist's shape). */
function Tick({
  name,
  value,
  label,
  defaultChecked,
  testId,
}: {
  readonly name: string;
  readonly value?: string;
  readonly label: string;
  readonly defaultChecked: boolean;
  readonly testId?: string;
}): React.JSX.Element {
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <input
        id={id}
        type="checkbox"
        name={name}
        {...(value === undefined ? {} : { value })}
        defaultChecked={defaultChecked}
        className="size-4"
        data-testid={testId}
      />
      <label htmlFor={id} className="text-sm">
        {label}
      </label>
    </div>
  );
}

/**
 * A form that survives its own refusal: dispatched from `onSubmit` so React
 * does not reset it. `resetOnSuccess` empties an "add" form once the row it
 * added is on the page; an edit form keeps what it saved.
 */
function KeptForm<T>({
  action,
  csrfField,
  hidden,
  success,
  label,
  submit,
  submitTestId,
  variant,
  resetOnSuccess = false,
  children,
  render,
}: {
  readonly action: ConsoleAction<T>;
  readonly csrfField: React.ReactNode;
  readonly hidden: Readonly<Record<string, string>>;
  readonly success?: string;
  readonly label: string;
  readonly submit: string;
  readonly submitTestId: string;
  readonly variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  readonly resetOnSuccess?: boolean;
  readonly children?: React.ReactNode;
  /** For a form whose controls draw the action's field errors. */
  readonly render?: (state: ActionResult<T> | undefined) => React.ReactNode;
}): React.JSX.Element {
  const [state, dispatch, pending] = useActionState<ActionResult<T> | undefined, FormData>(
    action,
    IDLE,
  );
  const [, startTransition] = useTransition();
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (resetOnSuccess && state?.ok === true) form.current?.reset();
  }, [state, resetOnSuccess]);

  return (
    <form
      ref={form}
      action={dispatch}
      aria-label={label}
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => {
          dispatch(data);
        });
      }}
    >
      {csrfField}
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {children}
      {render?.(state)}
      <Button
        type="submit"
        loading={pending}
        {...(variant === undefined ? {} : { variant })}
        data-testid={submitTestId}
      >
        {submit}
      </Button>
      <FormMessage state={state} {...(success === undefined ? {} : { success })} />
    </form>
  );
}

/* ----------------------------------------------------------------- menus */

export function NewMenuForm({
  businessId,
  csrfField,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('menus');
  return (
    <KeptForm
      action={createMenu}
      csrfField={csrfField}
      hidden={{ businessId }}
      label={t('newMenu')}
      submit={t('create')}
      submitTestId="menu-create"
      render={(state) => (
        <>
          <Input
            name="name"
            label={t('name')}
            required
            maxLength={120}
            error={errorOf(state, 'name')}
            data-testid="menu-name"
          />
          <TextArea
            name="description"
            label={t('description')}
            error={errorOf(state, 'description')}
          />
          <Input
            name="currency"
            label={t('currency')}
            hint={t('currencyHint')}
            required
            minLength={3}
            maxLength={3}
            autoCapitalize="characters"
            error={errorOf(state, 'currency')}
            data-testid="menu-currency"
          />
          <Input
            name="position"
            type="number"
            min={0}
            max={10_000}
            label={t('position')}
            hint={t('positionHint')}
            error={errorOf(state, 'position')}
          />
        </>
      )}
    />
  );
}

export function MenuDetailsForm({
  businessId,
  menuId,
  name,
  description,
  position,
  csrfField,
}: {
  readonly businessId: string;
  readonly menuId: string;
  readonly name: string;
  readonly description: string | null;
  readonly position: number;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('menus');
  return (
    <KeptForm
      action={saveMenu}
      csrfField={csrfField}
      hidden={{ businessId, menuId }}
      success={t('saved')}
      label={t('detailsTitle')}
      submit={t('save')}
      submitTestId="menu-save"
      render={(state) => (
        <>
          <Input
            name="name"
            label={t('name')}
            required
            maxLength={120}
            defaultValue={name}
            error={errorOf(state, 'name')}
            data-testid="menu-name"
          />
          <TextArea
            name="description"
            label={t('description')}
            defaultValue={description}
            error={errorOf(state, 'description')}
          />
          <Input
            name="position"
            type="number"
            min={0}
            max={10_000}
            label={t('position')}
            hint={t('positionHint')}
            defaultValue={String(position)}
            error={errorOf(state, 'position')}
          />
        </>
      )}
    />
  );
}

/** One archive button — a form of its own, so it posts with scripting off. */
function ArchiveForm({
  action,
  hidden,
  label,
  submit,
  submitTestId,
  csrfField,
}: {
  readonly action: ConsoleAction<null>;
  readonly hidden: Readonly<Record<string, string>>;
  readonly label: string;
  readonly submit: string;
  readonly submitTestId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  return (
    <KeptForm
      action={action}
      csrfField={csrfField}
      hidden={hidden}
      label={label}
      submit={submit}
      submitTestId={submitTestId}
      variant="secondary"
    />
  );
}

export function ArchiveMenuForm({
  businessId,
  menuId,
  menuName,
  csrfField,
}: {
  readonly businessId: string;
  readonly menuId: string;
  readonly menuName: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('menus');
  return (
    <ArchiveForm
      action={archiveMenu}
      hidden={{ businessId, menuId }}
      label={t('archiveMenuLabel', { name: menuName })}
      submit={t('archiveMenu')}
      submitTestId="menu-archive"
      csrfField={csrfField}
    />
  );
}

/* -------------------------------------------------------------- sections */

export function SectionForm({
  businessId,
  menuId,
  section,
  csrfField,
}: {
  readonly businessId: string;
  readonly menuId: string;
  /** Absent for the "add a section" form. */
  readonly section?: {
    readonly id: string;
    readonly name: string;
    readonly description: string | null;
    readonly position: number;
  };
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('menus');
  const adding = section === undefined;
  return (
    <KeptForm
      action={adding ? createSection : saveSection}
      csrfField={csrfField}
      hidden={adding ? { businessId, menuId } : { businessId, sectionId: section.id }}
      success={adding ? t('sectionAdded') : t('saved')}
      label={adding ? t('newSection') : t('sectionLabel', { name: section.name })}
      submit={adding ? t('addSection') : t('saveSection')}
      submitTestId={adding ? 'section-create' : `section-save-${section.id}`}
      resetOnSuccess={adding}
      render={(state) => (
        <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
          <Input
            name="name"
            label={t('sectionName')}
            required
            maxLength={120}
            defaultValue={section?.name ?? ''}
            error={errorOf(state, 'name')}
            data-testid={adding ? 'section-name' : `section-name-${section.id}`}
          />
          <Input
            name="position"
            type="number"
            min={0}
            max={10_000}
            label={t('position')}
            defaultValue={section === undefined ? '' : String(section.position)}
            error={errorOf(state, 'position')}
          />
          <div className="sm:col-span-2">
            <TextArea
              name="description"
              label={t('description')}
              defaultValue={section?.description ?? null}
              error={errorOf(state, 'description')}
            />
          </div>
        </div>
      )}
    />
  );
}

export function ArchiveSectionForm({
  businessId,
  sectionId,
  sectionName,
  csrfField,
}: {
  readonly businessId: string;
  readonly sectionId: string;
  readonly sectionName: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('menus');
  return (
    <ArchiveForm
      action={archiveSection}
      hidden={{ businessId, sectionId }}
      label={t('archiveSectionLabel', { name: sectionName })}
      submit={t('archiveSection')}
      submitTestId={`section-archive-${sectionId}`}
      csrfField={csrfField}
    />
  );
}

/* ---------------------------------------------------------------- dishes */

export function DishForm({
  businessId,
  menuId,
  sectionId,
  currency,
  item,
  dietary,
  photos,
  photoMax,
  csrfField,
}: {
  readonly businessId: string;
  readonly menuId: string;
  readonly sectionId: string;
  /** The menu's, for the price box's hint; the action reads it again from the API. */
  readonly currency: string;
  /** Absent for a new dish. */
  readonly item?: MenuItem;
  readonly dietary: readonly DietaryOption[];
  readonly photos: readonly PhotoOption[];
  readonly photoMax: number;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('menus');
  const adding = item === undefined;
  const marked = new Set(item?.dietary ?? []);
  /*
   * A mark already on the dish that the catalogue no longer lists (an
   * administrator retired it) is shown, ticked, so saving the dish is the act
   * that drops it — and the API then refuses it by name, which is the truth.
   */
  const retired = (item?.dietary ?? []).filter(
    (key) => !dietary.some((option) => option.key === key),
  );
  /*
   * A photo on the dish that the gallery read did not list (past its page, or
   * no longer offered) is carried back unchanged, so saving the price never
   * drops a photo the manager cannot see here (P97c's hidden-field rule).
   */
  const unseen = (item?.photoIds ?? []).filter((id) => !photos.some((photo) => photo.id === id));
  return (
    <KeptForm
      action={adding ? createItem : saveItem}
      csrfField={csrfField}
      hidden={{
        businessId,
        menuId,
        sectionId,
        ...(adding ? {} : { itemId: item.id }),
      }}
      success={t('saved')}
      label={adding ? t('newDish') : t('dishLabel', { name: item.name })}
      submit={adding ? t('addDish') : t('saveDish')}
      submitTestId="dish-save"
      render={(state) => (
        <>
          <Input
            name="name"
            label={t('dishName')}
            required
            maxLength={120}
            defaultValue={item?.name ?? ''}
            error={errorOf(state, 'name')}
            data-testid="dish-name"
          />
          <TextArea
            name="description"
            label={t('description')}
            defaultValue={item?.description ?? null}
            error={errorOf(state, 'description')}
            testId="dish-description"
          />
          <Input
            name="price"
            inputMode="decimal"
            label={t('price', { currency })}
            hint={t('priceHint')}
            mono
            defaultValue={priceInputOf(item?.priceMinor ?? null, currency)}
            error={errorOf(state, 'priceMinor')}
            data-testid="dish-price"
          />
          <fieldset className="space-y-2">
            <legend className="type-label">{t('dietary')}</legend>
            {dietary.length === 0 && retired.length === 0 ? (
              <p className="text-sm text-foreground-muted" data-testid="dietary-empty">
                {t('dietaryEmpty')}
              </p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-3">
                {dietary.map((option) => (
                  <Tick
                    key={option.key}
                    name="dietary"
                    value={option.key}
                    label={option.label}
                    defaultChecked={marked.has(option.key)}
                    testId={`dish-dietary-${option.key}`}
                  />
                ))}
                {retired.map((key) => (
                  <Tick
                    key={key}
                    name="dietary"
                    value={key}
                    label={t('retiredMark', { key })}
                    defaultChecked
                  />
                ))}
              </div>
            )}
            {errorOf(state, 'dietary') === undefined ? null : (
              <p role="alert" className="text-xs text-danger">
                {errorOf(state, 'dietary')}
              </p>
            )}
          </fieldset>
          <Tick
            name="popular"
            label={t('popular')}
            defaultChecked={item?.popular ?? false}
            testId="dish-popular"
          />
          <Tick
            name="available"
            label={t('available')}
            defaultChecked={item?.available ?? true}
            testId="dish-available"
          />
          {unseen.map((id) => (
            <input key={id} type="hidden" name="photoIds" value={id} />
          ))}
          <PhotoChecklist
            name="photoIds"
            legend={t('photos')}
            hint={t('photosHint', { max: photoMax })}
            emptyMessage={t('photosEmpty')}
            photos={photos}
            selected={item?.photoIds ?? []}
          />
          {errorOf(state, 'photoIds') === undefined ? null : (
            <p role="alert" className="text-xs text-danger">
              {errorOf(state, 'photoIds')}
            </p>
          )}
          <Input
            name="position"
            type="number"
            min={0}
            max={10_000}
            label={t('position')}
            defaultValue={item === undefined ? '' : String(item.position)}
            error={errorOf(state, 'position')}
          />
        </>
      )}
    />
  );
}

export function ArchiveDishForm({
  businessId,
  menuId,
  itemId,
  itemName,
  csrfField,
}: {
  readonly businessId: string;
  readonly menuId: string;
  readonly itemId: string;
  readonly itemName: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('menus');
  return (
    <ArchiveForm
      action={archiveItem}
      hidden={{ businessId, menuId, itemId }}
      label={t('archiveDishLabel', { name: itemName })}
      submit={t('archiveDish')}
      submitTestId="dish-archive"
      csrfField={csrfField}
    />
  );
}

/* ----------------------------------------------------------- Menu Vision */

/**
 * Read a photograph of a printed menu. The photograph must be one of the
 * listing's own (the API refuses anything else), so the form offers the
 * gallery; an uploader sits beside it for somebody who may add to the gallery
 * (`permission.business.edit`, which the upload route asks), and for anybody
 * else a sentence says where photographs come from.
 */
export function MenuImportForm({
  businessId,
  photos,
  mayUpload,
  csrfField,
}: {
  readonly businessId: string;
  readonly photos: readonly PhotoOption[];
  readonly mayUpload: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('menus.vision');
  const [uploaded, setUploaded] = useState<readonly PhotoOption[]>([]);
  const offered = [
    ...uploaded,
    ...photos.filter((photo) => !uploaded.some((u) => u.id === photo.id)),
  ];
  return (
    <div className="space-y-4">
      {mayUpload ? (
        <MediaUploader
          ownerType="business"
          ownerId={businessId}
          label={t('upload')}
          onUploaded={(media) => {
            setUploaded((current) => [
              {
                id: media.id,
                label: t('uploadedLabel', { n: current.length + 1 }),
                ...(media.url === undefined ? {} : { thumbnail: media.url }),
              },
              ...current,
            ]);
          }}
        />
      ) : (
        <p className="text-sm text-foreground-muted" data-testid="vision-no-upload">
          {t('noUpload')}
        </p>
      )}
      <KeptForm
        key={uploaded[0]?.id ?? 'gallery'}
        action={startMenuImport}
        csrfField={csrfField}
        hidden={{ businessId }}
        label={t('formTitle')}
        submit={t('read')}
        submitTestId="vision-read"
        render={(state) => (
          <>
            <PhotoPicker
              name="mediaId"
              label={t('photo')}
              hint={t('photoHint')}
              emptyMessage={t('photoEmpty')}
              noneLabel={t('photoNone')}
              photos={offered}
              selected={uploaded[0]?.id ?? null}
              {...(errorOf(state, 'mediaId') === undefined
                ? {}
                : { error: errorOf(state, 'mediaId') })}
            />
            <Input
              name="currency"
              label={t('currency')}
              hint={t('currencyHint')}
              required
              minLength={3}
              maxLength={3}
              autoCapitalize="characters"
              error={errorOf(state, 'currency')}
              data-testid="vision-currency"
            />
          </>
        )}
      />
    </div>
  );
}

interface DraftRow {
  readonly key: string;
  readonly name: string;
  readonly description: string | null;
  readonly price: string;
  readonly dietary: readonly string[];
}

interface DraftSectionRow {
  readonly key: string;
  readonly name: string;
  readonly description: string | null;
  readonly items: readonly DraftRow[];
}

let nextKey = 0;
function freshKey(): string {
  nextKey += 1;
  return `new-${String(nextKey)}`;
}

/**
 * The reviewer's copy of a Menu Vision draft. The **structure** — which
 * sections and dishes there are — is React state, so a dish read by mistake
 * can be removed and one the model missed added; the **values** are
 * uncontrolled inputs keyed on each row, renumbered on every render, and read
 * by `parseDraftForm` with the same `.strict()` schema `apply` takes. A
 * refusal lists its places ("Section 2, dish 1") above the buttons, because a
 * draft is long and the row can be scrolled away.
 */
export function DraftEditor({
  businessId,
  importId,
  currency,
  draft,
  dietary,
  csrfField,
}: {
  readonly businessId: string;
  readonly importId: string;
  readonly currency: string;
  readonly draft: MenuDraft;
  readonly dietary: readonly DietaryOption[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('menus.draft');
  const [sections, setSections] = useState<readonly DraftSectionRow[]>(() =>
    draft.sections.map((section, i) => ({
      key: `s${String(i)}`,
      name: section.name,
      description: section.description,
      items: section.items.map((item, j) => ({
        key: `s${String(i)}i${String(j)}`,
        name: item.name,
        description: item.description,
        price: priceInputOf(item.priceMinor, currency),
        dietary: item.dietary,
      })),
    })),
  );
  const [state, dispatch, pending] = useActionState<ActionResult<MenuImport> | undefined, FormData>(
    applyMenuImport,
    IDLE,
  );
  const [, startTransition] = useTransition();

  const blankItem = (): DraftRow => ({
    key: freshKey(),
    name: '',
    description: null,
    price: '',
    dietary: [],
  });
  const withItems = (index: number, change: (items: readonly DraftRow[]) => readonly DraftRow[]) =>
    setSections((current) =>
      current.map((section, i) =>
        i === index ? { ...section, items: change(section.items) } : section,
      ),
    );

  const errors: readonly FieldError[] = state !== undefined && !state.ok ? state.fieldErrors : [];

  return (
    <form
      action={dispatch}
      aria-label={t('formTitle')}
      className="space-y-6"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => {
          dispatch(data);
        });
      }}
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="importId" value={importId} />
      <input type="hidden" name={DRAFT_FIELDS.sections} value={String(sections.length)} />
      <Input
        name={DRAFT_FIELDS.name}
        label={t('menuName')}
        required
        maxLength={120}
        defaultValue={draft.name}
        data-testid="draft-name"
      />
      <TextArea
        name={DRAFT_FIELDS.description}
        label={t('menuDescription')}
        defaultValue={draft.description}
      />

      {sections.map((section, i) => {
        const at = DRAFT_FIELDS.section(i);
        return (
          <fieldset
            key={section.key}
            className="space-y-4 rounded-md border border-border p-4"
            data-testid={`draft-section-${String(i)}`}
          >
            <legend className="type-label px-1">{t('section', { n: i + 1 })}</legend>
            <input type="hidden" name={`${at}.items`} value={String(section.items.length)} />
            <Input
              name={`${at}.name`}
              label={t('sectionName')}
              required
              maxLength={120}
              defaultValue={section.name}
            />
            <TextArea
              name={`${at}.description`}
              label={t('sectionDescription')}
              defaultValue={section.description}
            />
            <ol className="space-y-4">
              {section.items.map((item, j) => {
                const it = DRAFT_FIELDS.item(i, j);
                const chosen = new Set(item.dietary);
                return (
                  <li
                    key={item.key}
                    className="space-y-3 border-t border-border pt-4"
                    data-testid={`draft-item-${String(i)}-${String(j)}`}
                  >
                    <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
                      <Input
                        name={`${it}.name`}
                        label={t('dishName', { n: j + 1 })}
                        required
                        maxLength={120}
                        defaultValue={item.name}
                      />
                      <Input
                        name={`${it}.price`}
                        inputMode="decimal"
                        label={t('price', { currency })}
                        hint={t('priceHint')}
                        mono
                        defaultValue={item.price}
                        data-testid={`draft-price-${String(i)}-${String(j)}`}
                      />
                    </div>
                    <TextArea
                      name={`${it}.description`}
                      label={t('dishDescription')}
                      defaultValue={item.description}
                    />
                    {dietary.length === 0 ? null : (
                      <fieldset className="grid gap-2 sm:grid-cols-3">
                        <legend className="sr-only">{t('dietaryFor', { n: j + 1 })}</legend>
                        {dietary.map((option) => (
                          <Tick
                            key={option.key}
                            name={`${it}.dietary`}
                            value={option.key}
                            label={option.label}
                            defaultChecked={chosen.has(option.key)}
                          />
                        ))}
                      </fieldset>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        withItems(i, (items) => items.filter((row) => row.key !== item.key))
                      }
                      aria-label={t('removeDishLabel', { name: item.name || t('unnamed') })}
                    >
                      {t('removeDish')}
                    </Button>
                  </li>
                );
              })}
            </ol>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => withItems(i, (items) => [...items, blankItem()])}
                data-testid={`draft-add-dish-${String(i)}`}
              >
                {t('addDish')}
              </Button>
              {sections.length > 1 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setSections((current) => current.filter((row) => row.key !== section.key))
                  }
                  aria-label={t('removeSectionLabel', { name: section.name || t('unnamed') })}
                >
                  {t('removeSection')}
                </Button>
              ) : null}
            </div>
          </fieldset>
        );
      })}

      <Button
        type="button"
        variant="secondary"
        onClick={() =>
          setSections((current) => [
            ...current,
            { key: freshKey(), name: '', description: null, items: [blankItem()] },
          ])
        }
      >
        {t('addSection')}
      </Button>

      {errors.length === 0 ? null : (
        <ul className="space-y-1 text-sm text-danger" data-testid="draft-errors">
          {errors.map((error) => {
            const place = draftErrorPlace(error.path);
            return (
              <li key={`${error.path}:${error.message}`}>
                {place.item !== undefined
                  ? t('errorAtDish', {
                      section: place.section ?? 0,
                      dish: place.item,
                      message: error.message,
                    })
                  : place.section !== undefined
                    ? t('errorAtSection', { section: place.section, message: error.message })
                    : error.message}
              </li>
            );
          })}
        </ul>
      )}
      <Button type="submit" loading={pending} data-testid="draft-apply">
        {t('apply')}
      </Button>
      <FormMessage state={state} />
    </form>
  );
}

export function DiscardDraftForm({
  businessId,
  importId,
  csrfField,
}: {
  readonly businessId: string;
  readonly importId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('menus.draft');
  return (
    <KeptForm
      action={discardMenuImport}
      csrfField={csrfField}
      hidden={{ businessId, importId }}
      label={t('discardTitle')}
      submit={t('discard')}
      submitTestId="draft-discard"
      variant="secondary"
    />
  );
}

/* -------------------------------------------------------------- ordering */

export interface LinkableProvider {
  readonly key: string;
  readonly modes: readonly OrderingMode[];
  readonly reportsOrders: boolean;
}

/**
 * Link a provider. The choices are the providers `GET …/ordering/links`
 * offers, each with the modes it serves that have no active link yet (one
 * per provider and mode is the API's rule), so every pair offered is one the
 * API accepts. Provider and mode are one select so a mode the chosen provider
 * does not serve cannot be picked.
 */
export function OrderingLinkForm({
  businessId,
  providers,
  csrfField,
}: {
  readonly businessId: string;
  readonly providers: readonly LinkableProvider[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('menus.ordering');
  const [choice, setChoice] = useState('');
  const [provider, mode] = choice.split(':');
  return (
    <KeptForm
      action={linkOrdering}
      csrfField={csrfField}
      hidden={{ businessId, provider: provider ?? '', mode: mode ?? '' }}
      // No success line: the page remounts this form with what is still
      // offered, and the new link arriving in the list above is the answer (P83d).
      label={t('formTitle')}
      submit={t('link')}
      submitTestId="ordering-link"
      resetOnSuccess
      render={(state) => (
        <>
          <Select
            label={t('choice')}
            required
            value={choice}
            onChange={setChoice}
            options={[
              { value: '', label: t('choose') },
              ...providers.flatMap((entry) =>
                entry.modes.map((each) => ({
                  value: `${entry.key}:${each}`,
                  label: t('choiceLabel', {
                    provider: entry.key === 'direct' ? t('providers.direct') : entry.key,
                    mode: t(`modes.${each}`),
                  }),
                })),
              ),
            ]}
            data-testid="ordering-choice"
          />
          <Input
            name="externalRef"
            label={provider === 'direct' ? t('directRef') : t('externalRef')}
            hint={provider === 'direct' ? t('directRefHint') : t('externalRefHint')}
            required
            maxLength={500}
            error={errorOf(state, 'externalRef')}
            data-testid="ordering-ref"
          />
        </>
      )}
    />
  );
}

export function UnlinkForm({
  businessId,
  linkId,
  label,
  csrfField,
}: {
  readonly businessId: string;
  readonly linkId: string;
  readonly label: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('menus.ordering');
  return (
    <KeptForm
      action={unlinkOrdering}
      csrfField={csrfField}
      hidden={{ businessId, linkId }}
      label={label}
      submit={t('unlink')}
      submitTestId={`ordering-unlink-${linkId}`}
      variant="secondary"
    />
  );
}
