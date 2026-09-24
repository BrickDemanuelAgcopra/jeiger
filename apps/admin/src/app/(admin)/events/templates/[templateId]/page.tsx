/**
 * One event template: every version of it (`EVT-10`, feature map §11 row 13's
 * "Template versioning"; P87b).
 *
 * The list page shows that a blueprint is at v3. This is the half that makes
 * the number mean something — what v1 and v2 said.
 *
 * ## Why there is a table of bodies here at all
 *
 * `notification_templates` keeps a version **counter** and no history, and it
 * is right to: `CFG-2` already writes an `admin_audit` row carrying `before`
 * and `after` for every administrator's edit, so the history is in the one
 * place an auditor already looks. An **organizer's** template is edited by the
 * organizer, which writes no audit row and should not — so without
 * `event_template_versions` a version number would name a body nobody can
 * read, here or anywhere. `ai_prompts` is the precedent this follows.
 *
 * ## Read-only
 *
 * No verb on this page. Editing a blueprint, reverting one and deleting one
 * are the organizer's decisions, made on their own routes under their own
 * ownership check; a console that made them from here would be writing in
 * somebody else's account.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '@jeiger/ui';
import type { EventTemplateContent } from '@jeiger/contracts';

import { Facts, Key, json } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash } from '@/components/table';
import { readEventTemplate } from '@/lib/server/community';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ readonly templateId: string }>;
}): Promise<Metadata> {
  return { title: `Template ${(await params).templateId.slice(0, 8)}` };
}

export default async function EventTemplatePage({
  params,
}: {
  readonly params: Promise<{ readonly templateId: string }>;
}): Promise<React.JSX.Element> {
  const { templateId } = await params;
  const template = await readEventTemplate(templateId);

  if (!template.ok) {
    return (
      <>
        <PageHeader title="Event template" description="One blueprint and every version of it." />
        <Panel title="Template">
          <ReadNotice reason={template.reason} />
        </Panel>
      </>
    );
  }

  const versions = template.data.versions ?? [];

  return (
    <>
      <PageHeader
        title={template.data.name}
        description="One organizer’s blueprint and every version of it. Read-only: editing and applying it are the organizer’s own decisions."
      />

      <Panel title="This template">
        <Facts
          items={[
            ['Id', <Key key="id">{template.data.id}</Key>],
            ['Owner', template.data.ownerUserId ?? <Dash key="owner" />],
            [
              'Produces',
              <Badge key="kind" tone="neutral">
                {template.data.producesType}
              </Badge>,
            ],
            ['Current version', `v${template.data.version}`],
            [
              'Events made from it',
              template.data.appliedCount === 0 ? <Dash key="used" /> : template.data.appliedCount,
            ],
            ['Created', template.data.createdAt.slice(0, 16).replace('T', ' ')],
            ['Updated', template.data.updatedAt.slice(0, 16).replace('T', ' ')],
          ]}
        />
        <p className="mt-4 text-sm text-foreground-muted">
          “Events made from it” counts events that still exist: the record goes with the event when
          it is deleted.{' '}
          <Link href="/events/templates" className="underline underline-offset-2">
            Back to every template
          </Link>
          .
        </p>
      </Panel>

      <Panel
        title="Versions"
        description="Newest first. A version is never rewritten — an edit writes the next one."
      >
        {versions.length === 0 ? (
          <EmptyNotice>
            No version of this template can be read. A body an older build wrote that no longer
            matches the schema is left out rather than shown half-read.
          </EmptyNotice>
        ) : (
          <DataTable
            caption="Every saved body of this template, newest first"
            columns={[
              { key: 'version', header: 'Version', numeric: true },
              { key: 'saved', header: 'Saved', mono: true },
              { key: 'title', header: 'Title' },
              { key: 'shape', header: 'Format' },
              { key: 'place', header: 'Place', mono: true },
              { key: 'lists', header: 'Themes / topics / hosts', numeric: true },
            ]}
            rows={versions.map((version) => ({
              key: String(version.version),
              cells: {
                version:
                  version.version === template.data.version ? (
                    <Badge tone="success">v{version.version}</Badge>
                  ) : (
                    `v${version.version}`
                  ),
                saved: version.createdAt.slice(0, 16).replace('T', ' '),
                title: version.content.title ?? <Dash />,
                shape: shapeOf(version.content),
                place: version.content.venueBusinessId ?? version.content.address ?? <Dash />,
                lists: `${version.content.themeProductIds.length} / ${version.content.topicIds.length} / ${version.content.hosts.length}`,
              },
            }))}
            empty="No version of this template can be read."
          />
        )}
      </Panel>

      <Panel
        title="The current body"
        description="Exactly what the next event made from this template starts with."
      >
        <pre className="overflow-x-auto rounded-md bg-surface-muted p-3 text-xs">
          {json(template.data.versions?.[0]?.content)}
        </pre>
        <p className="mt-2 text-sm text-foreground-muted">
          It carries no date, no participants and no meeting link: a blueprint has no date, an
          invitation list is the event’s, and an online link is shown per viewer by the event’s own
          decision service.
        </p>
      </Panel>
    </>
  );
}

/** "in_person, free" — the two columns a template fixes that an organizer notices. */
function shapeOf(content: EventTemplateContent): string {
  return `${content.format}, ${content.isPaid ? 'paid' : 'free'}`;
}
