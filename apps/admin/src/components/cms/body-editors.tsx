'use client';

/**
 * One editor per body schema (P90c · `CMS-1`; `CMS_BODY_SCHEMAS`).
 *
 * Each takes the parsed body, the language tab that is open and the errors
 * the last save or publish returned, and hands back a new body. Per-language
 * text is read from `locales[locale]` — or, where that language has no entry
 * yet, from an empty one that the first keystroke creates — so opening a tab
 * never writes anything by itself.
 */

import {
  CMS_ANNOUNCEMENT_TONES,
  CMS_MAX_SECTION_POSITION,
  CMS_VISIBLE_TO_ANYONE,
  type CmsAnnouncementBody,
  type CmsDocumentKind,
  type CmsHomeSectionBody,
  type CmsHomeSectionItem,
  type CmsHomeSectionKind,
  type CmsNavItem,
  type CmsNavMenuBody,
  type CmsPageBody,
  type CmsPageKind,
  type CmsSeoBody,
  type CmsSeoFields,
  type FieldError,
  type LegalDocumentBody,
  type MediaView,
} from '@jeiger/contracts';

import { BlocksEditor } from '@/components/cms/blocks-editor';
import {
  CheckField,
  NumberField,
  RowErrors,
  RowTools,
  SelectField,
  TextField,
  UtcDateTimeField,
} from '@/components/cms/fields';
import { MediaPicker } from '@/components/cms/media-picker';
import { VisibilityEditor, type VisibilityOptions } from '@/components/cms/visibility-editor';
import { CMS_KIND_LABELS, cmsErrorsUnder } from '@/lib/cms-consoles';
import { emptyLocaleEntry, moveItem } from '@/lib/cms-editing';

export interface EditorContext {
  readonly locale: string;
  readonly errors: readonly FieldError[];
  readonly gallery: readonly MediaView[];
  /** The kinds the console holds, for a page's or a band's kind select. */
  readonly kinds: readonly CmsDocumentKind[] | undefined;
  readonly visibility: VisibilityOptions;
}

interface Props<T> {
  readonly body: T;
  readonly context: EditorContext;
  readonly onChange: (body: T) => void;
}

const str = (value: string | null): string => value ?? '';

function entryOf<T>(record: Readonly<Record<string, T>>, locale: string, fallback: T): T {
  return Object.hasOwn(record, locale) ? (record[locale] as T) : fallback;
}

function kindOptions<K extends CmsDocumentKind>(
  kinds: readonly CmsDocumentKind[] | undefined,
  current: K,
) {
  const list =
    kinds === undefined || kinds.includes(current) ? (kinds ?? [current]) : [...kinds, current];
  return list.map((value) => ({ value: value as K, label: CMS_KIND_LABELS[value] }));
}

function SeoFields({
  seo,
  path,
  errors,
  onChange,
}: {
  readonly seo: CmsSeoFields;
  readonly path: string;
  readonly errors: readonly FieldError[];
  readonly onChange: (seo: CmsSeoFields) => void;
}): React.JSX.Element {
  return (
    <fieldset className="grid gap-2 rounded-card border border-border p-3">
      <legend className="px-1 text-sm font-medium">Search and sharing</legend>
      <TextField
        label="SEO title (blank: the title)"
        nullable
        path={`${path}.title`}
        errors={errors}
        value={seo.title}
        onChange={(title) => {
          onChange({ ...seo, title });
        }}
      />
      <TextField
        label="SEO description"
        nullable
        multiline
        path={`${path}.description`}
        errors={errors}
        value={seo.description}
        onChange={(description) => {
          onChange({ ...seo, description });
        }}
      />
    </fieldset>
  );
}

/* ------------------------------------------------------------------- page */

type PageLocale = CmsPageBody['locales'][string];

export function PageBodyEditor({
  body,
  context: ctx,
  onChange,
}: Props<CmsPageBody>): React.JSX.Element {
  const { locale, errors, gallery } = ctx;
  const entry = entryOf(body.locales, locale, emptyLocaleEntry('page') as PageLocale);
  const at = `locales.${locale}`;
  const setEntry = (next: PageLocale) => {
    onChange({ ...body, locales: { ...body.locales, [locale]: next } });
  };
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField<CmsPageKind>
          label="Kind"
          path="kind"
          errors={errors}
          value={body.kind}
          options={kindOptions(ctx.kinds, body.kind)}
          onChange={(kind) => {
            onChange({ ...body, kind });
          }}
        />
        <MediaPicker
          label="Social card picture"
          path="ogMediaId"
          errors={errors}
          value={body.ogMediaId}
          gallery={gallery}
          onChange={(ogMediaId) => {
            onChange({ ...body, ogMediaId });
          }}
        />
      </div>
      <CheckField
        label="Hide from search engines (noindex)"
        path="noindex"
        errors={errors}
        checked={body.noindex}
        onChange={(noindex) => {
          onChange({ ...body, noindex });
        }}
      />
      <TextField
        label="Title"
        path={`${at}.title`}
        errors={errors}
        value={entry.title}
        onChange={(title) => {
          setEntry({ ...entry, title: str(title) });
        }}
      />
      <TextField
        label="Summary (optional)"
        nullable
        multiline
        path={`${at}.summary`}
        errors={errors}
        value={entry.summary}
        onChange={(summary) => {
          setEntry({ ...entry, summary });
        }}
      />
      <BlocksEditor
        blocks={entry.blocks}
        path={`${at}.blocks`}
        errors={errors}
        gallery={gallery}
        onChange={(blocks) => {
          setEntry({ ...entry, blocks });
        }}
      />
      <SeoFields
        seo={entry.seo}
        path={`${at}.seo`}
        errors={errors}
        onChange={(seo) => {
          setEntry({ ...entry, seo });
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ legal */

type LegalLocale = LegalDocumentBody['locales'][string];

export function LegalBodyEditor({
  body,
  context: ctx,
  onChange,
}: Props<LegalDocumentBody>): React.JSX.Element {
  const { locale, errors, gallery } = ctx;
  const entry = entryOf(body.locales, locale, emptyLocaleEntry('legal') as LegalLocale);
  const at = `locales.${locale}`;
  const setEntry = (next: LegalLocale) => {
    onChange({ ...body, locales: { ...body.locales, [locale]: next } });
  };
  return (
    <div className="grid gap-4">
      <CheckField
        label="The next published version requires every account to accept it again"
        hint="Leave this off for a correction. When on, anybody who accepted an earlier version is asked again; nothing is blocked while they have not (PRD §12 q728)."
        path="requiresAcceptance"
        errors={errors}
        checked={body.requiresAcceptance}
        onChange={(requiresAcceptance) => {
          onChange({ ...body, requiresAcceptance });
        }}
      />
      <TextField
        label="Title"
        path={`${at}.title`}
        errors={errors}
        value={entry.title}
        onChange={(title) => {
          setEntry({ ...entry, title: str(title) });
        }}
      />
      <TextField
        label="What changed (optional)"
        hint="Shown beside a request to accept again."
        nullable
        multiline
        path={`${at}.changeSummary`}
        errors={errors}
        value={entry.changeSummary}
        onChange={(changeSummary) => {
          setEntry({ ...entry, changeSummary });
        }}
      />
      <BlocksEditor
        blocks={entry.blocks}
        path={`${at}.blocks`}
        errors={errors}
        gallery={gallery}
        onChange={(blocks) => {
          setEntry({ ...entry, blocks });
        }}
      />
      <SeoFields
        seo={entry.seo}
        path={`${at}.seo`}
        errors={errors}
        onChange={(seo) => {
          setEntry({ ...entry, seo });
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------ home section */

type Heading = CmsHomeSectionBody['locales'][string];
const EMPTY_HEADING: Heading = { title: '', subtitle: null };

function HeadingFields({
  heading,
  path,
  errors,
  onChange,
}: {
  readonly heading: Heading;
  readonly path: string;
  readonly errors: readonly FieldError[];
  readonly onChange: (heading: Heading) => void;
}): React.JSX.Element {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <TextField
        label="Title"
        path={`${path}.title`}
        errors={errors}
        value={heading.title}
        onChange={(title) => {
          onChange({ ...heading, title: str(title) });
        }}
      />
      <TextField
        label="Subtitle (optional)"
        nullable
        path={`${path}.subtitle`}
        errors={errors}
        value={heading.subtitle}
        onChange={(subtitle) => {
          onChange({ ...heading, subtitle });
        }}
      />
    </div>
  );
}

export function SectionBodyEditor({
  body,
  context: ctx,
  onChange,
}: Props<CmsHomeSectionBody>): React.JSX.Element {
  const { locale, errors, gallery } = ctx;
  const setItems = (items: CmsHomeSectionItem[]) => {
    onChange({ ...body, items });
  };
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <SelectField<CmsHomeSectionKind>
          label="Kind"
          path="kind"
          errors={errors}
          value={body.kind}
          options={kindOptions(ctx.kinds, body.kind)}
          onChange={(kind) => {
            onChange({ ...body, kind });
          }}
        />
        <TextField
          label="Region"
          hint="global, or one country's ISO code (GB)."
          mono
          path="region"
          errors={errors}
          value={body.region}
          onChange={(region) => {
            const value = str(region).trim();
            onChange({
              ...body,
              region: value.toLowerCase() === 'global' ? 'global' : value.toUpperCase(),
            });
          }}
        />
        <NumberField
          label="Position"
          hint="0 is above the grid; n is after the nth card."
          path="afterPosition"
          errors={errors}
          value={body.afterPosition}
          min={0}
          max={CMS_MAX_SECTION_POSITION}
          onChange={(afterPosition) => {
            onChange({ ...body, afterPosition });
          }}
        />
        <UtcDateTimeField
          label="Starts"
          path="startsAt"
          errors={errors}
          value={body.startsAt}
          onChange={(startsAt) => {
            onChange({ ...body, startsAt });
          }}
        />
        <UtcDateTimeField
          label="Ends"
          path="endsAt"
          errors={errors}
          value={body.endsAt}
          onChange={(endsAt) => {
            onChange({ ...body, endsAt });
          }}
        />
        <TextField
          label="Goes to (optional)"
          hint="A path on the site, like /events."
          nullable
          mono
          path="href"
          errors={errors}
          value={body.href}
          onChange={(href) => {
            onChange({ ...body, href });
          }}
        />
      </div>
      <MediaPicker
        label="Band picture"
        path="mediaId"
        errors={errors}
        value={body.mediaId}
        gallery={gallery}
        onChange={(mediaId) => {
          onChange({ ...body, mediaId });
        }}
      />
      <HeadingFields
        heading={entryOf(body.locales, locale, EMPTY_HEADING)}
        path={`locales.${locale}`}
        errors={errors}
        onChange={(heading) => {
          onChange({ ...body, locales: { ...body.locales, [locale]: heading } });
        }}
      />

      <section className="grid gap-3" aria-label="Items">
        <h4 className="text-sm font-semibold">Items ({body.items.length} of 24)</h4>
        <p className="text-xs text-foreground-muted">
          Each item is written here — a title, a picture and a path. Nothing is looked up for it, so
          a featured business that renames keeps the name written here (PRD §12 q729).
        </p>
        {body.items.length === 0 ? (
          <p className="text-sm text-foreground-muted">No items.</p>
        ) : null}
        <ol className="grid gap-3">
          {body.items.map((item, index) => {
            const at = `items.${String(index)}`;
            const set = (next: CmsHomeSectionItem) => {
              setItems(body.items.map((entry, other) => (other === index ? next : entry)));
            };
            return (
              <li
                // Items have no id; the index is their identity in the band too.
                // eslint-disable-next-line react/no-array-index-key
                key={index}
                className="grid gap-2 rounded-card border border-border p-3"
                data-testid="cms-section-item"
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">Item {index + 1}</span>
                  <RowTools
                    label={`item ${String(index + 1)}`}
                    index={index}
                    count={body.items.length}
                    onMove={(to) => {
                      setItems(moveItem(body.items, index, to));
                    }}
                    onRemove={() => {
                      setItems(body.items.filter((_, other) => other !== index));
                    }}
                  />
                </div>
                <HeadingFields
                  heading={entryOf(item.locales, locale, EMPTY_HEADING)}
                  path={`${at}.locales.${locale}`}
                  errors={errors}
                  onChange={(heading) => {
                    set({ ...item, locales: { ...item.locales, [locale]: heading } });
                  }}
                />
                <div className="grid gap-2 sm:grid-cols-2">
                  <MediaPicker
                    label="Picture"
                    path={`${at}.mediaId`}
                    errors={errors}
                    value={item.mediaId}
                    gallery={gallery}
                    onChange={(mediaId) => {
                      set({ ...item, mediaId });
                    }}
                  />
                  <TextField
                    label="Goes to (optional)"
                    nullable
                    mono
                    path={`${at}.href`}
                    errors={errors}
                    value={item.href}
                    onChange={(href) => {
                      set({ ...item, href });
                    }}
                  />
                </div>
                <RowErrors
                  errors={cmsErrorsUnder(errors, at)}
                  shown={[
                    `${at}.mediaId`,
                    `${at}.href`,
                    `${at}.locales.${locale}.title`,
                    `${at}.locales.${locale}.subtitle`,
                  ]}
                />
              </li>
            );
          })}
        </ol>
        <div>
          <button
            type="button"
            disabled={body.items.length >= 24}
            className="rounded border border-border px-3 py-1.5 text-sm hover:bg-surface-muted disabled:opacity-40"
            onClick={() => {
              setItems([
                ...body.items,
                { mediaId: null, href: null, locales: { [locale]: { title: '', subtitle: null } } },
              ]);
            }}
          >
            Add item
          </button>
        </div>
      </section>
    </div>
  );
}

/* --------------------------------------------------------------- nav menu */

export function NavMenuEditor({
  body,
  context: ctx,
  onChange,
}: Props<CmsNavMenuBody>): React.JSX.Element {
  const { locale, errors } = ctx;
  const topLevel = body.items.filter((item) => item.parentId === null).map((item) => item.id);
  const setItems = (items: CmsNavItem[]) => {
    onChange({ ...body, items });
  };
  const freshId = () => {
    let n = body.items.length + 1;
    while (body.items.some((item) => item.id === `item-${String(n)}`)) n += 1;
    return `item-${String(n)}`;
  };
  return (
    <section className="grid gap-3" aria-label="Menu items">
      <p className="text-xs text-foreground-muted">
        Items are drawn in this order. A child sits under a top-level item of this menu (one level
        of nesting). Labels are per language — switch the language tab above to write another.
      </p>
      {body.items.length === 0 ? (
        <p className="text-sm text-foreground-muted">
          No items. A menu published empty draws nothing; one never published leaves the site&apos;s
          built-in links in place.
        </p>
      ) : null}
      <ol className="grid gap-3">
        {body.items.map((item, index) => {
          const at = `items.${String(index)}`;
          const set = (next: CmsNavItem) => {
            setItems(body.items.map((entry, other) => (other === index ? next : entry)));
          };
          const parents = topLevel.filter((id) => id !== item.id);
          return (
            <li
              key={`${item.id}-${String(index)}`}
              className="grid gap-2 rounded-card border border-border p-3"
              data-testid="cms-nav-item"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">
                  {item.parentId === null ? '' : '↳ '}
                  {entryOf<string>(item.labels, locale, '') || item.id}
                </span>
                <RowTools
                  label={`menu item ${item.id}`}
                  index={index}
                  count={body.items.length}
                  onMove={(to) => {
                    setItems(moveItem(body.items, index, to));
                  }}
                  onRemove={() => {
                    // Children of a removed parent move to the top level rather
                    // than pointing at nothing.
                    setItems(
                      body.items
                        .filter((_, other) => other !== index)
                        .map((entry) =>
                          entry.parentId === item.id
                            ? Object.assign({}, entry, { parentId: null })
                            : entry,
                        ),
                    );
                  }}
                />
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <TextField
                  label={`Label (${locale})`}
                  path={`${at}.labels.${locale}`}
                  errors={errors}
                  value={entryOf<string>(item.labels, locale, '')}
                  onChange={(label) => {
                    set({ ...item, labels: { ...item.labels, [locale]: str(label) } });
                  }}
                />
                <TextField
                  label="Goes to"
                  hint="A path like /events, or an https:// address."
                  mono
                  path={`${at}.href`}
                  errors={errors}
                  value={item.href}
                  onChange={(href) => {
                    set({ ...item, href: str(href) });
                  }}
                />
                <TextField
                  label="Id"
                  hint="Lower-case words joined by - or _."
                  mono
                  path={`${at}.id`}
                  errors={errors}
                  value={item.id}
                  onChange={(id) => {
                    const next = str(id);
                    // Keep children attached when a parent is renamed.
                    setItems(
                      body.items.map((entry, other) =>
                        other === index
                          ? { ...entry, id: next }
                          : entry.parentId === item.id
                            ? { ...entry, parentId: next }
                            : entry,
                      ),
                    );
                  }}
                />
                <TextField
                  label="Icon (optional)"
                  hint="A kebab-case icon name; a surface that does not know it draws none."
                  nullable
                  mono
                  path={`${at}.icon`}
                  errors={errors}
                  value={item.icon}
                  onChange={(icon) => {
                    set({ ...item, icon });
                  }}
                />
                <SelectField
                  label="Under"
                  path={`${at}.parentId`}
                  errors={errors}
                  value={item.parentId ?? ''}
                  options={[
                    { value: '', label: 'Top level' },
                    ...parents.map((id) => ({ value: id, label: id })),
                  ]}
                  onChange={(parentId) => {
                    set({ ...item, parentId: parentId === '' ? null : parentId });
                  }}
                />
              </div>
              <VisibilityEditor
                rule={item.visibility}
                path={`${at}.visibility`}
                errors={errors}
                options={ctx.visibility}
                onChange={(visibility) => {
                  set({ ...item, visibility });
                }}
              />
              <RowErrors
                errors={cmsErrorsUnder(errors, at).filter(
                  (error) => !error.path.startsWith(`${at}.visibility`),
                )}
                shown={[
                  `${at}.labels.${locale}`,
                  `${at}.href`,
                  `${at}.id`,
                  `${at}.icon`,
                  `${at}.parentId`,
                ]}
              />
            </li>
          );
        })}
      </ol>
      <div>
        <button
          type="button"
          disabled={body.items.length >= 100}
          className="rounded border border-border px-3 py-1.5 text-sm hover:bg-surface-muted disabled:opacity-40"
          onClick={() => {
            setItems([
              ...body.items,
              {
                id: freshId(),
                parentId: null,
                icon: null,
                href: '/',
                labels: { [locale]: '' },
                visibility: { ...CMS_VISIBLE_TO_ANYONE },
              },
            ]);
          }}
        >
          Add menu item
        </button>
      </div>
    </section>
  );
}

/* ----------------------------------------------------------- announcement */

type AnnouncementLocale = CmsAnnouncementBody['locales'][string];

export function AnnouncementEditor({
  body,
  context: ctx,
  onChange,
}: Props<CmsAnnouncementBody>): React.JSX.Element {
  const { locale, errors } = ctx;
  const entry = entryOf(
    body.locales,
    locale,
    emptyLocaleEntry('announcement') as AnnouncementLocale,
  );
  const at = `locales.${locale}`;
  const setEntry = (next: AnnouncementLocale) => {
    onChange({ ...body, locales: { ...body.locales, [locale]: next } });
  };
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <SelectField
          label="Tone"
          path="tone"
          errors={errors}
          value={body.tone}
          options={CMS_ANNOUNCEMENT_TONES.map((value) => ({ value, label: value }))}
          onChange={(tone) => {
            onChange({ ...body, tone });
          }}
        />
        <UtcDateTimeField
          label="Starts"
          path="startsAt"
          errors={errors}
          value={body.startsAt}
          onChange={(startsAt) => {
            onChange({ ...body, startsAt });
          }}
        />
        <UtcDateTimeField
          label="Ends"
          path="endsAt"
          errors={errors}
          value={body.endsAt}
          onChange={(endsAt) => {
            onChange({ ...body, endsAt });
          }}
        />
      </div>
      <CheckField
        label="People may dismiss it"
        path="dismissible"
        errors={errors}
        checked={body.dismissible}
        onChange={(dismissible) => {
          onChange({ ...body, dismissible });
        }}
      />
      <TextField
        label="Title"
        path={`${at}.title`}
        errors={errors}
        value={entry.title}
        onChange={(title) => {
          setEntry({ ...entry, title: str(title) });
        }}
      />
      <TextField
        label="Message"
        multiline
        path={`${at}.body`}
        errors={errors}
        value={entry.body}
        onChange={(value) => {
          setEntry({ ...entry, body: str(value) });
        }}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          label="Button label (optional)"
          nullable
          path={`${at}.ctaLabel`}
          errors={errors}
          value={entry.ctaLabel}
          onChange={(ctaLabel) => {
            setEntry({ ...entry, ctaLabel });
          }}
        />
        <TextField
          label="Goes to (optional)"
          hint="A path, or an https:// address."
          nullable
          mono
          path="href"
          errors={errors}
          value={body.href}
          onChange={(href) => {
            onChange({ ...body, href });
          }}
        />
      </div>
      <VisibilityEditor
        rule={body.visibility}
        path="visibility"
        errors={errors}
        options={ctx.visibility}
        onChange={(visibility) => {
          onChange({ ...body, visibility });
        }}
      />
    </div>
  );
}

/* -------------------------------------------------------------------- seo */

type SeoLocale = CmsSeoBody['locales'][string];

export function SeoBodyEditor({
  body,
  context: ctx,
  onChange,
}: Props<CmsSeoBody>): React.JSX.Element {
  const { locale, errors, gallery } = ctx;
  const entry = entryOf(body.locales, locale, emptyLocaleEntry('seo') as SeoLocale);
  const at = `locales.${locale}`;
  const setEntry = (next: SeoLocale) => {
    onChange({ ...body, locales: { ...body.locales, [locale]: next } });
  };
  return (
    <div className="grid gap-4">
      <CheckField
        label="Hide this path from search engines (noindex)"
        path="noindex"
        errors={errors}
        checked={body.noindex}
        onChange={(noindex) => {
          onChange({ ...body, noindex });
        }}
      />
      <MediaPicker
        label="Social card picture"
        path="ogMediaId"
        errors={errors}
        value={body.ogMediaId}
        gallery={gallery}
        onChange={(ogMediaId) => {
          onChange({ ...body, ogMediaId });
        }}
      />
      <TextField
        label="Title"
        path={`${at}.title`}
        errors={errors}
        value={entry.title}
        onChange={(title) => {
          setEntry({ ...entry, title: str(title) });
        }}
      />
      <TextField
        label="Description (optional)"
        nullable
        multiline
        path={`${at}.description`}
        errors={errors}
        value={entry.description}
        onChange={(description) => {
          setEntry({ ...entry, description });
        }}
      />
    </div>
  );
}
