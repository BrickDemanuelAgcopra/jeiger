/**
 * One channel: its settings, and every template that uses it (`NOT-1`).
 *
 * §40 lists Email, SMS and Push as three nodes. They are three views of the
 * same table filtered by `channel`, plus whatever configuration that channel
 * has — so this is the screen and the pages pass a channel.
 *
 * ## Provider credentials are environment values, and the screen says so
 *
 * `notification.email_provider_order` is a config row: the order adapters are
 * tried in, filtered to the ones whose credentials are actually deployed. The
 * credentials themselves are not rows and must not be — CLAUDE.md's first
 * absolute prohibition is committing secrets, and a console able to read them
 * would be a console able to leak them. A provider whose secret is not deployed
 * therefore resolves *out of the order* rather than failing at send time, and
 * that is worth stating on the screen an operator goes to when nothing arrives.
 */

import { Badge } from '@jeiger/ui';
import type { NotificationChannel } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { SettingsScreen } from '@/components/config/settings-screen';
import { TemplateEditor } from '@/components/notifications/template-editor';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { listTemplates } from '@/lib/server/notifications';
import { currentSession } from '@/lib/server/roles';

export async function ChannelScreen({
  channel,
  locale,
  configPrefixes,
  note,
}: {
  readonly channel: NotificationChannel;
  readonly locale: string;
  /** The `config` families this channel's settings live under. */
  readonly configPrefixes: readonly string[];
  /** What is true about this channel's delivery that a row cannot say. */
  readonly note: React.ReactNode;
}): Promise<React.JSX.Element> {
  const [session, templates, settings] = await Promise.all([
    currentSession(),
    listTemplates(),
    listConfig(),
  ]);

  const canEdit = session !== undefined && can(session, 'permission.notification.edit');
  const canEditConfig = session !== undefined && can(session, 'permission.config.edit');

  const rows = templates.ok
    ? templates.data.filter((row) => row.channel === channel && row.locale === locale)
    : [];
  const enabled = rows.filter((row) => row.enabled).length;

  return (
    <>
      <Panel title="How this channel is delivered">{note}</Panel>

      <Panel
        title="Templates"
        description={
          templates.ok
            ? `${rows.length} catalogued for this channel in ${locale}; ${enabled} enabled.`
            : undefined
        }
        actions={
          <Badge mono size="sm">
            {locale}
          </Badge>
        }
      >
        {templates.ok ? (
          rows.length === 0 ? (
            <EmptyNotice>
              No catalogued trigger fans out to this channel. A channel absent from a
              trigger&rsquo;s catalogue entry has no seeded row, so it never sends — which is the
              default for every family but Account.
            </EmptyNotice>
          ) : (
            <div>
              {rows.map((row) => (
                <TemplateEditor
                  key={`${row.key}:${row.channel}:${row.locale}`}
                  template={row}
                  canEdit={canEdit}
                  csrfField={<CsrfField />}
                />
              ))}
            </div>
          )
        ) : (
          <ReadNotice reason={templates.reason} />
        )}
      </Panel>

      {configPrefixes.length === 0 ? null : (
        <SettingsScreen
          settings={settings}
          canEdit={canEditConfig}
          prefixes={configPrefixes}
          emptyMessage="This channel has no configuration rows of its own — its behaviour is the adapter's, and the adapter's credentials are environment values rather than configuration."
        />
      )}
    </>
  );
}
