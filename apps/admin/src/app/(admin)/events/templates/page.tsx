/**
 * Events ▸ Templates (`EVT-10`, feature map §11 row 13, §27 row 2, §40; P87b).
 *
 * Every reusable blueprint on the platform, newest first, filtered by owner or
 * by the kind it produces.
 *
 * ## A template is not an event, so this is not an Events list
 *
 * The five siblings under Events are the same list under different filters
 * (P55). This one is not: a blueprint has no date, no status, no participants
 * and no place in anybody's calendar, and it lives in its own tables. Putting
 * it through `EventScreen` would have meant a column of dashes and a filter
 * that matches nothing.
 *
 * ## Read-only, and "availability" is three other consoles'
 *
 * §11's Super Admin column for this row is "Template versioning, availability".
 * The first half is what the table shows — a version, and the bodies behind it
 * on the row's own page. The second half is a flag, an entitlement and a config
 * row, each edited on the console that owns it and each linked below, so this
 * screen resolves them and states them rather than offering a second editor
 * (P54). Creating, editing and applying a blueprint are the **organizer's**
 * decisions; a console that made them from here would be writing in somebody
 * else's account.
 *
 * ## Nothing here says a number nobody has measured
 *
 * "Used" counts events made from a template **that still exist** — the
 * application row goes with the event (`ON DELETE CASCADE`), which is the
 * honest figure: a draft the organizer deleted is not a use anybody can point
 * at. A template nobody has applied shows a dash, never a `0` beside rows that
 * have real counts (P85e).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import { CREATABLE_EVENT_TYPES, type CreatableEventType } from '@jeiger/contracts';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { listEventTemplates } from '@/lib/server/community';

export const metadata: Metadata = { title: 'Event templates' };

export default async function EventTemplatesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const ownerUserId = one(params['ownerUserId']);
  const producesType = CREATABLE_EVENT_TYPES.find(
    (value): value is CreatableEventType => value === one(params['producesType']),
  );

  const templates = await listEventTemplates({
    ...(ownerUserId === undefined ? {} : { ownerUserId }),
    ...(producesType === undefined ? {} : { producesType }),
  });
  const filtered = ownerUserId !== undefined || producesType !== undefined;

  return (
    <>
      <PageHeader
        title="Event templates"
        description="EVT-10’s Pro templates: a saved set of answers to the event form that an organizer applies to produce an event. Read-only — creating, editing and applying one are the organizer’s own decisions."
      />

      <Panel
        title="Availability"
        description="Whether templates work at all, and how many one account may keep. Every value here is edited on the console that owns it."
      >
        {templates.ok ? (
          <>
            <p className="text-sm text-foreground-muted">
              Templates are{' '}
              {templates.data.availability.flagOn ? (
                <Badge tone="success">on</Badge>
              ) : (
                <Badge tone="neutral">off</Badge>
              )}{' '}
              globally — the{' '}
              <Link href="/system/feature-flags" className="underline underline-offset-2">
                <span className="font-mono">{templates.data.availability.flagKey}</span> flag
              </Link>
              , resolved with no country and no plan. An account also needs{' '}
              <Link href="/subscriptions/entitlements" className="underline underline-offset-2">
                <span className="font-mono">{templates.data.availability.featureKey}</span>
              </Link>{' '}
              from its plan, which is what §11 calls “Pro”; the matrix ships empty, so until a plan
              grants it every organizer is refused with reason{' '}
              <span className="font-mono">plan</span>.
            </p>
            <p className="mt-2 text-sm text-foreground-muted">
              One account may keep{' '}
              <span className="font-medium">{templates.data.availability.maxPerOwner}</span>{' '}
              templates —{' '}
              <Link href="/system/global-settings" className="underline underline-offset-2">
                <span className="font-mono">event.max_templates</span>
              </Link>
              . That bounds what is kept, not what may be applied.
            </p>
            <p className="mt-2 text-sm text-foreground-muted">
              Applying a template asks for the kind it produces as well, so a blueprint is never a
              way past the gate on what it makes: a template that produces a fundraiser still needs{' '}
              <span className="font-mono">event.create.fundraising</span> and the{' '}
              <span className="font-mono">fundraising</span> flag.
            </p>
          </>
        ) : (
          <ReadNotice reason={templates.reason} />
        )}
      </Panel>

      <Panel
        title="Templates"
        description={
          templates.ok
            ? pageSummary(
                templates.data.items.length,
                templates.data.total,
                'templates on this page',
              )
            : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Input
              name="ownerUserId"
              label="Owner"
              defaultValue={ownerUserId ?? ''}
              placeholder="Account id"
            />
            <Select
              name="producesType"
              label="Produces"
              defaultValue={producesType ?? ''}
              options={[
                { value: '', label: '— any kind —' },
                ...CREATABLE_EVENT_TYPES.map((value) => ({ value, label: value })),
              ]}
            />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {templates.ok ? (
          <DataTable
            caption="Event templates, with the account that owns each one"
            columns={[
              { key: 'name', header: 'Name' },
              { key: 'produces', header: 'Produces' },
              { key: 'version', header: 'Version', numeric: true },
              { key: 'used', header: 'Used', numeric: true },
              { key: 'owner', header: 'Owner', mono: true },
              { key: 'updated', header: 'Updated', mono: true },
            ]}
            rows={templates.data.items.map((template) => ({
              key: template.id,
              cells: {
                name: (
                  <Link
                    href={`/events/templates/${template.id}`}
                    className="font-medium underline underline-offset-2"
                  >
                    {template.name}
                  </Link>
                ),
                produces: <Badge tone="neutral">{template.producesType}</Badge>,
                version: `v${template.version}`,
                // A dash, not a zero: nobody has applied it yet.
                used: template.appliedCount === 0 ? <Dash /> : template.appliedCount,
                // Null once the owner's account is erased, which deletes the
                // blueprint — so this is a row that should not exist.
                owner: template.ownerUserId ?? <Dash />,
                updated: template.updatedAt.slice(0, 16).replace('T', ' '),
              },
            }))}
            empty={
              filtered
                ? 'No template matched that filter.'
                : 'Nobody has saved an event template yet.'
            }
          />
        ) : (
          <ReadNotice reason={templates.reason} />
        )}
      </Panel>
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
