/**
 * One notification template, across every channel it fans out to (`NOT-1`).
 *
 * ## Every catalogued channel is shown, with or without a row
 *
 * `GET /admin/notifications/templates/:key` answers only the *stored* rows, so
 * a channel with no copy would simply be absent — which reads as "this trigger
 * does not use email" rather than "nobody has written the email yet". The
 * catalogue says which channels a trigger has; this page renders one editor per
 * catalogued channel and fills in a blank for the ones with no row.
 *
 * ## Locale is a URL parameter because a translation is a different row
 *
 * The editor writes `(key, channel, locale)`. Switching locale here is
 * switching which rows are being edited, not a display toggle — so it belongs
 * in the address, where it can be linked to.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Badge, Button, Input } from '@jeiger/ui';
import { notificationTemplate } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { TemplateEditor } from '@/components/notifications/template-editor';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { can } from '@/lib/operator';
import { byAddress, templateRows, type AdminTemplate } from '@/lib/server/notifications';
import { currentSession } from '@/lib/server/roles';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ readonly key: string }>;
}): Promise<Metadata> {
  return { title: decodeURIComponent((await params).key) };
}

export default async function TemplatePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly key: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const key = decodeURIComponent((await params).key);
  const locale = one((await searchParams)['locale']) ?? 'en';

  const definition = notificationTemplate(key);
  // A key the catalogue does not know is a 404 rather than an empty editor: the
  // catalogue is the only place a key exists, so an unknown one is a typo.
  if (definition === undefined) notFound();

  const [session, rows] = await Promise.all([currentSession(), templateRows(key)]);
  const canEdit = session !== undefined && can(session, 'permission.notification.edit');
  const stored = rows.ok ? byAddress(rows.data) : new Map<string, AdminTemplate>();

  return (
    <>
      <PageHeader
        title={key}
        description={definition.description}
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge mono size="sm">
              {definition.category}
            </Badge>
            {definition.transactional ? (
              <Badge mono size="sm" tone="uv">
                transactional
              </Badge>
            ) : null}
            {definition.placeholder ? (
              <Badge mono size="sm" tone="warning">
                placeholder
              </Badge>
            ) : null}
          </div>
        }
      />

      <Panel title="Where this key comes from">
        <p className="text-sm text-foreground-muted">{definition.source}</p>
        <p className="pt-2 text-sm text-foreground-muted">
          Variables the trigger supplies:{' '}
          {definition.variables.length === 0 ? (
            <span className="text-foreground-subtle">none</span>
          ) : (
            <span className="font-mono">{definition.variables.join(', ')}</span>
          )}
          . The engine refuses a trigger that omits one, so a missing value is a refused send rather
          than a sentence with a hole in it. Copy that mentions a variable the trigger does not
          supply is the opposite problem, and the editor warns about it on save.
        </p>
      </Panel>

      <Panel title="Locale">
        <form className="flex items-end gap-3">
          <Input
            name="locale"
            label="Locale"
            mono
            defaultValue={locale}
            containerClassName="w-40"
          />
          <Button type="submit" variant="secondary">
            Edit this locale
          </Button>
        </form>
        <p className="pt-2 text-xs text-foreground-muted">
          A translation is a row of its own. Saving here writes{' '}
          <span className="font-mono">
            ({key}, channel, {locale})
          </span>
          .
        </p>
      </Panel>

      {rows.ok ? (
        <Panel
          title="Channels"
          description="Every channel this trigger fans out to. A channel with no row has never had copy written — which is not the same as being switched off."
        >
          <div>
            {definition.channels.map((channel) => (
              <TemplateEditor
                key={channel}
                template={
                  stored.get(`${key}:${channel}:${locale}`) ??
                  blank(key, channel, locale, definition)
                }
                canEdit={canEdit}
                csrfField={<CsrfField />}
              />
            ))}
          </div>
        </Panel>
      ) : (
        <Panel title="Channels">
          <ReadNotice reason={rows.reason} />
        </Panel>
      )}

      <Panel title="History">
        <p className="text-sm text-foreground-muted">
          Every save bumps <span className="font-mono">version</span> and writes{' '}
          <span className="font-mono">admin_audit</span> with both sides, in the same transaction —
          so the copy that went out last week is recoverable.{' '}
          <Link
            className="text-link underline underline-offset-2"
            href={
              `/system/audit-logs?entityType=notification_template&entityId=${encodeURIComponent(key)}` as Route
            }
          >
            This template&rsquo;s changes
          </Link>
          .
        </p>
      </Panel>
    </>
  );
}

/**
 * The editor's shape for a channel with no stored row.
 *
 * Everything catalogue-derived is real; the copy is empty and `stored` is
 * false, which is what the badge reads. Inventing a row here would be
 * misleading only if it claimed to be stored — it says the opposite.
 */
function blank(
  key: string,
  channel: AdminTemplate['channel'],
  locale: string,
  definition: NonNullable<ReturnType<typeof notificationTemplate>>,
): AdminTemplate {
  return {
    key,
    channel,
    locale,
    category: definition.category,
    description: definition.description,
    source: definition.source,
    transactional: definition.transactional,
    placeholder: definition.placeholder,
    variables: definition.variables,
    subject: '',
    body: '',
    deepLinkTpl: null,
    enabled: false,
    sender: null,
    delayPolicy: null,
    audienceRule: null,
    frequencyCap: null,
    throttle: null,
    version: 0,
    stored: false,
    updatedBy: null,
    updatedAt: null,
  };
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}
