/**
 * System ▸ Maintenance (feature map §38 "maintenance mode", §40).
 *
 * Three configuration keys and one switch:
 *
 * | Key | What it does |
 * | --- | --- |
 * | `maintenance.enabled` | serve the maintenance response to everyone outside the allow-list |
 * | `maintenance.message` | the copy shown while it is on |
 * | `maintenance.allowed_roles` | the internal roles that keep full access |
 *
 * The switch has its own action rather than going through the generic config
 * editor — see `actions/maintenance.actions.ts` for why — and the other two are
 * ordinary rows, editable here so the message can be written *before* the
 * platform goes off rather than during.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { MaintenanceForm } from '@/components/maintenance/maintenance-form';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { SettingsScreen } from '@/components/config/settings-screen';
import { can } from '@/lib/operator';
import { listConfig, valueAt } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Maintenance' };

export default async function MaintenancePage(): Promise<React.JSX.Element> {
  const [session, settings] = await Promise.all([currentSession(), listConfig()]);
  if (session === undefined) notFound();

  const canEdit = can(session, 'permission.config.edit');
  const enabledSetting = settings.ok
    ? settings.data.find((setting) => setting.key === 'maintenance.enabled')
    : undefined;
  const enabled =
    enabledSetting === undefined ? false : valueAt(enabledSetting, 'global').value === true;

  return (
    <>
      <PageHeader
        title="Maintenance"
        description="The platform-wide switch, and the copy and allow-list that go with it."
        actions={
          <Badge tone={enabled ? 'danger' : 'success'} mono>
            {enabled ? 'offline' : 'serving'}
          </Badge>
        }
      />

      <Panel
        title="The switch"
        description="Writes maintenance.enabled at the global scope, audited like any other change."
      >
        {!settings.ok ? (
          <ReadNotice reason={settings.reason} />
        ) : canEdit ? (
          <MaintenanceForm enabled={enabled} csrfField={<CsrfField />} />
        ) : (
          <output className="block text-sm text-foreground-muted">
            Maintenance mode is currently <strong>{enabled ? 'on' : 'off'}</strong>. Changing it
            needs <span className="font-mono">permission.config.edit</span>, which you do not hold.
          </output>
        )}
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={canEdit}
        prefixes={['maintenance.']}
        emptyMessage="No maintenance keys are catalogued."
      />

      <Panel title="Before you use it">
        <ul className="list-disc space-y-1 pl-5 text-sm text-foreground-muted">
          <li>
            <span className="font-mono">maintenance.allowed_roles</span> defaults to{' '}
            <span className="font-mono">super_admin</span> only. Widen it first if somebody else
            needs to work through the window.
          </li>
          <li>
            The key&rsquo;s own scope is <span className="font-mono">brand</span>, so a brand
            override is possible — the switch above always writes{' '}
            <span className="font-mono">global</span>, because &ldquo;maintenance mode&rdquo; with
            an unstated scope is how somebody believes the platform is down when one brand is.
          </li>
          <li>
            Background workers are not gated by this. A settlement or an erasure job already
            enqueued still runs, which is usually what you want and occasionally is not.
          </li>
        </ul>
      </Panel>
    </>
  );
}
