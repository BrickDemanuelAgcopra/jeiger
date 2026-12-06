/**
 * Businesses ▸ Categories/Services/Amenities/Attributes (`TAX-1`, `TAX-3`,
 * feature map §3, §40).
 *
 * The vocabulary a business is described with: the category tree it sits in,
 * the attribute groups each category asks about, how those attributes map onto
 * search filters, and which categories are eligible for which capabilities.
 *
 * ## The public list is shown beside the administrative one
 *
 * `/taxonomy/categories` is `@Public()` and is what a consumer's filter list is
 * built from. "It is in the admin table" does not mean "a visitor can filter by
 * it" — a `disabled` category is in the first and in neither of the others —
 * and the badge on each row says which. That is also this task's first
 * acceptance criterion: create a category here, and see it appear there.
 *
 * ## A filter mapping is what makes an attribute searchable
 *
 * `AttributeFilterMapping` names the OpenSearch field, the kind of filter and
 * the control a client renders. An attribute with none is a fact stored on a
 * listing that nobody can search by, which is a legitimate choice and a common
 * mistake — so the table says which is which rather than leaving a blank.
 */

import type { Metadata } from 'next';
import { Badge } from '@jeiger/ui';
import type { Category, CategoryNode } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { CategoryRow, CreateCategoryForm } from '@/components/taxonomy/category-forms';
import {
  RemoveEligibilityButton,
  SetEligibilityForm,
} from '@/components/taxonomy/eligibility-forms';
import { can } from '@/lib/operator';
import { CONSOLE_ROWS, categoriesShown, consoleQueryOf } from '@/lib/taxonomy-console';
import { currentSession } from '@/lib/server/roles';
import {
  listAttributeGroups,
  listCategories,
  listCategoryEligibility,
  publicCategories,
} from '@/lib/server/taxonomy';

export const metadata: Metadata = { title: 'Categories/Services/Amenities/Attributes' };

const PAGE_PATH = '/businesses/categories-services-amenities-attributes';

export default async function CategoriesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = consoleQueryOf((await searchParams)['q']);
  const [session, categories, publicList, groups, eligibility] = await Promise.all([
    currentSession(),
    listCategories(),
    publicCategories(),
    listAttributeGroups(),
    listCategoryEligibility(),
  ]);

  const canEdit = session !== undefined && can(session, 'permission.taxonomy.edit');

  /*
   * The public route answers a *tree* when asked for one and a flat list
   * otherwise; either way what matters here is which ids a visitor can see, so
   * the comparison is on a set of ids and not on a shape.
   */
  const publicIds = new Set(publicList.ok ? flatten(publicList.data).map((row) => row.id) : []);
  const flat = categories.ok ? categories.data : [];
  const byId = new Map(flat.map((row) => [row.id, row]));
  // TASK-273: the trees mirror Yelp's list; the console draws at most CONSOLE_ROWS.
  const { shown, matched } = categoriesShown(flat, query);

  return (
    <>
      <PageHeader
        title="Categories/Services/Amenities/Attributes"
        description="The vocabulary a business is described with. A category reaches a consumer's filters only when it is active — the admin table and the public list are different questions, and both are shown."
      />

      {canEdit ? null : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.taxonomy.read</span> and not{' '}
          <span className="font-mono">permission.taxonomy.edit</span>, so the taxonomy is listed and
          no editors are offered.
        </output>
      )}

      <Panel
        title="Categories"
        description={
          categories.ok
            ? `${flat.length} catalogued; ${publicIds.size} offered publicly.`
            : undefined
        }
      >
        {categories.ok ? (
          flat.length === 0 ? (
            <EmptyNotice>
              The category tree ships empty. Nothing in the PRD or PDD names a starting taxonomy,
              and seeding one would be writing product decisions and shipping them as behaviour. Add
              the first root below.
            </EmptyNotice>
          ) : (
            <div className="space-y-3">
              <form
                method="get"
                action={PAGE_PATH}
                className="flex flex-wrap items-end gap-2"
                aria-label="Search the categories"
              >
                <div className="space-y-1 text-sm">
                  <label htmlFor="category-search" className="block type-label">
                    Search
                  </label>
                  <input
                    id="category-search"
                    type="search"
                    name="q"
                    defaultValue={query}
                    placeholder="Name, slug or synonym"
                    className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
                  />
                </div>
                <button type="submit" className="rounded-md border border-border px-3 py-2 text-sm">
                  Search
                </button>
              </form>
              <p className="text-sm text-foreground-muted">
                {query === ''
                  ? `The ${Math.min(CONSOLE_ROWS, flat.length)} most recently changed of ${flat.length}. Search to find any other.`
                  : `${matched} match "${query}"${matched > CONSOLE_ROWS ? `; the first ${CONSOLE_ROWS} are shown` : ''}.`}
              </p>
              <div>
                {shown.map((category) => (
                  <CategoryRow
                    key={category.id}
                    category={category}
                    parentName={
                      category.parentId === null
                        ? null
                        : (byId.get(category.parentId)?.name ?? null)
                    }
                    canEdit={canEdit}
                    publiclyVisible={publicIds.has(category.id)}
                    csrfField={<CsrfField />}
                  />
                ))}
              </div>
            </div>
          )
        ) : (
          <ReadNotice reason={categories.reason} />
        )}
      </Panel>

      {canEdit ? (
        <Panel title="Add a category">
          <CreateCategoryForm parents={flat} csrfField={<CsrfField />} />
        </Panel>
      ) : null}

      <Panel
        title="What a consumer is offered"
        description="GET /taxonomy/categories — public, unauthenticated, and the list every filter control is built from."
      >
        {publicList.ok ? (
          publicList.data.length === 0 ? (
            <EmptyNotice>
              The public list is empty. Every category is either disabled or the tree has no rows —
              consumer filters offer nothing at all in this state.
            </EmptyNotice>
          ) : (
            <p className="text-sm">
              {publicIds.size} categories are offered publicly ({rootsOf(publicList.data)} roots).
              Each row above says whether it is one of them.
            </p>
          )
        ) : (
          <ReadNotice reason={publicList.reason} />
        )}
      </Panel>

      <Panel
        title="Attributes and their filter mappings"
        description="TAX-3's per-category questions. An attribute with no mapping is stored on a listing and searchable by nobody."
      >
        {groups.ok ? (
          groups.data.length === 0 ? (
            <EmptyNotice>
              No attribute groups. <span className="font-mono">ATTRIBUTE_GROUP_SEED</span> in
              @jeiger/contracts names the shipped set, so an empty table means the seed has not been
              run against this database.
            </EmptyNotice>
          ) : (
            groups.data.map((group) => (
              <div key={group.id} className="pt-4 first:pt-0">
                <h3 className="text-sm font-medium">
                  {group.label}
                  <span className="ml-2 font-mono text-xs text-foreground-subtle">{group.key}</span>
                </h3>
                <DataTable
                  caption={`Attributes in the ${group.label} group, with their type, options and search-filter mapping.`}
                  empty="This group has no attributes."
                  columns={[
                    { key: 'label', header: 'Attribute' },
                    { key: 'key', header: 'Key', mono: true },
                    { key: 'type', header: 'Type', mono: true },
                    { key: 'options', header: 'Options' },
                    { key: 'filter', header: 'Filter mapping' },
                    { key: 'status', header: 'Status' },
                  ]}
                  rows={[...group.attributes].map((attribute) => ({
                    key: attribute.id,
                    cells: {
                      label: attribute.label,
                      key: attribute.key,
                      type: attribute.type,
                      options:
                        attribute.options.length === 0 ? (
                          <span className="text-xs text-foreground-subtle">—</span>
                        ) : (
                          <span className="font-mono text-xs">
                            {attribute.options.map((option) => option.key).join(', ')}
                          </span>
                        ),
                      filter:
                        attribute.filterMapping === null ? (
                          <Badge mono size="sm" tone="warning">
                            not searchable
                          </Badge>
                        ) : (
                          <span className="font-mono text-xs">
                            {attribute.filterMapping.field} · {attribute.filterMapping.kind} ·{' '}
                            {attribute.filterMapping.control}
                          </span>
                        ),
                      status: (
                        <Badge
                          mono
                          size="sm"
                          tone={attribute.status === 'active' ? 'success' : 'neutral'}
                        >
                          {attribute.status}
                        </Badge>
                      ),
                    },
                  }))}
                />
              </div>
            ))
          )
        ) : (
          <ReadNotice reason={groups.reason} />
        )}
      </Panel>

      <Panel
        title="Category eligibility"
        description="PDD §6 step 3's category half. The table ships empty, and empty means every category is eligible for everything — a row is a deliberate narrowing."
      >
        {eligibility.ok ? (
          <DataTable
            caption="Rules narrowing which categories may use which capability."
            empty="No rules. Every category is eligible for every capability — which is the shipped state, not a misconfiguration."
            columns={[
              { key: 'category', header: 'Category' },
              { key: 'feature', header: 'Capability', mono: true },
              { key: 'enabled', header: 'Decision' },
              { key: 'note', header: 'Note' },
              { key: 'updated', header: 'Changed', mono: true },
              ...(canEdit ? [{ key: 'remove', header: '' }] : []),
            ]}
            rows={eligibility.data.map((rule) => ({
              key: rule.id,
              cells: {
                category: byId.get(rule.categoryId)?.name ?? rule.categoryId,
                feature: rule.featureKey,
                enabled: (
                  <Badge mono size="sm" tone={rule.enabled ? 'success' : 'danger'}>
                    {rule.enabled ? 'eligible' : 'not eligible'}
                  </Badge>
                ),
                note: rule.note ?? '—',
                updated: rule.updatedAt.slice(0, 10),
                ...(canEdit
                  ? { remove: <RemoveEligibilityButton id={rule.id} csrfField={<CsrfField />} /> }
                  : {}),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={eligibility.reason} />
        )}
        {canEdit && categories.ok ? (
          <div className="mt-4">
            <SetEligibilityForm
              categories={categories.data.filter((category) => category.kind === 'business')}
              csrfField={<CsrfField />}
            />
          </div>
        ) : null}
      </Panel>
    </>
  );
}

/** A tree or a flat list, flattened — the public route answers either. */
function flatten(rows: readonly (Category | CategoryNode)[]): Category[] {
  return rows.flatMap((row) =>
    'children' in row && Array.isArray(row.children)
      ? [row as Category, ...flatten(row.children)]
      : [row as Category],
  );
}

/** The public list's roots, counted on whichever shape it answered. */
function rootsOf(rows: readonly (Category | CategoryNode)[]): number {
  return flatten(rows).filter((row) => row.parentId === null).length;
}
