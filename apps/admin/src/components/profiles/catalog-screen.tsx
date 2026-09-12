/**
 * One content catalogue, edited (`TAX-4`, feature map §35, §40).
 *
 * Shared by *Profiles ▸ Prompts & Opening Moves* and *Trust & Safety ▸
 * Reports*, because a report reason is a `catalog_items` row exactly as a
 * prompt is: a key, a locale, a label, an order and a metadata bag. Two screens
 * over one table with one editor.
 *
 * ## Which fields consume the catalogue is shown, and it is the warning
 *
 * `opening_moves` is the option source for a field that `PROF-3` makes
 * **mandatory in Canada**. Emptying it therefore makes a required field
 * unanswerable there — a failure that surfaces as a profile nobody can save,
 * two systems away from this screen. So the consumers are read from the field
 * catalogue and named here, derived rather than hard-coded so a field
 * re-pointed at another catalogue carries its warning with it.
 */

import { Badge, Button, Input, Select } from '@jeiger/ui';
import { CONTENT_CATALOGS, type ContentCatalog } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { CatalogItemRow, CreateCatalogItemForm } from '@/components/profiles/catalog-editor';
import { can } from '@/lib/operator';
import { catalogConsumers, listProfileFields } from '@/lib/server/profiles';
import { currentSession } from '@/lib/server/roles';
import { listCatalogItems } from '@/lib/server/taxonomy';

export async function CatalogScreen({
  catalog,
  locale,
  /** The catalogues this screen offers. A subset of `CONTENT_CATALOGS`. */
  offered = CONTENT_CATALOGS,
}: {
  readonly catalog: ContentCatalog;
  readonly locale: string;
  readonly offered?: readonly ContentCatalog[];
}): Promise<React.JSX.Element> {
  const [session, items, fields] = await Promise.all([
    currentSession(),
    listCatalogItems({ catalog, locale }),
    listProfileFields(),
  ]);

  const canEdit = session !== undefined && can(session, 'permission.catalog.edit');
  const consumers = fields.ok ? (catalogConsumers(fields.data).get(catalog) ?? []) : [];

  return (
    <>
      <Panel
        title="Catalogue"
        description="Pick a catalogue and a locale. A translation is a second row with the same key, so the locale here is also what a new item is created in."
      >
        <form className="grid items-end gap-3 sm:grid-cols-[1fr_10rem_auto]">
          <Select
            name="catalog"
            label="Catalogue"
            defaultValue={catalog}
            options={offered.map((value) => ({ value, label: value }))}
          />
          <Input name="locale" label="Locale" mono defaultValue={locale} />
          <Button type="submit" variant="secondary">
            Show
          </Button>
        </form>
      </Panel>

      {consumers.length === 0 ? null : (
        <Panel title="What reads this catalogue">
          <ul className="space-y-1 text-sm">
            {consumers.map((field) => (
              <li key={field.id} className="flex flex-wrap items-baseline gap-2">
                <span className="font-mono text-xs">{field.key}</span>
                <span className="text-foreground-muted">{field.label}</span>
                {field.regionRules.requiredIn.length > 0 ? (
                  <Badge mono size="sm" tone="warning">
                    {`required in ${field.regionRules.requiredIn.join(', ')}`}
                  </Badge>
                ) : null}
                {field.maxSelections === null ? null : (
                  <Badge mono size="sm">{`max ${field.maxSelections}`}</Badge>
                )}
              </li>
            ))}
          </ul>
          {consumers.some((field) => field.regionRules.requiredIn.length > 0) ? (
            <p className="pt-2 text-xs text-foreground-muted">
              One of these fields is mandatory somewhere. Emptying or disabling every item in this
              catalogue makes it unanswerable there — which surfaces as a profile nobody in that
              country can complete, two systems away from this screen.
            </p>
          ) : null}
        </Panel>
      )}

      <Panel
        title={catalog}
        description={items.ok ? `${items.data.length} item(s) in ${locale}.` : undefined}
      >
        {items.ok ? (
          items.data.length === 0 ? (
            <EmptyNotice>
              This catalogue is empty in <span className="font-mono">{locale}</span>. Every content
              catalogue ships empty on purpose — no JEIGER document names a single prompt, and
              seeding one would be writing product copy and shipping it as behaviour.
            </EmptyNotice>
          ) : (
            <div>
              {items.data.map((item) => (
                <CatalogItemRow
                  key={item.id}
                  item={item}
                  canEdit={canEdit}
                  csrfField={<CsrfField />}
                />
              ))}
            </div>
          )
        ) : (
          <ReadNotice reason={items.reason} />
        )}
      </Panel>

      {canEdit ? (
        <Panel title={`Add to ${catalog}`}>
          <CreateCatalogItemForm catalog={catalog} locale={locale} csrfField={<CsrfField />} />
        </Panel>
      ) : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.catalog.read</span> and not{' '}
          <span className="font-mono">permission.catalog.edit</span>, so this page shows the
          catalogue and offers no editors.
        </output>
      )}
    </>
  );
}
