/**
 * System ▸ Global Settings (`CFG-1`, feature map §38 first row, §40).
 *
 * The whole configuration catalogue. Feature map §38's opening row is a list of
 * roughly thirty things — "site name, logo, favicon, brand colors, currency,
 * date/time formats, default radius… maintenance mode, API versions, cron jobs,
 * file uploads, security" — and every one of them is a `config` row here rather
 * than a bespoke form, which is what CLAUDE.md means by "product rules live in
 * the `config` table, never in code".
 *
 * P31's second acceptance criterion runs through this page: an edit writes an
 * `admin_audit` row inside the same transaction, and each row links to that
 * entry's history.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { PageHeader } from '@/components/panel';
import { SettingsScreen } from '@/components/config/settings-screen';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Global Settings' };

export default async function GlobalSettingsPage(): Promise<React.JSX.Element> {
  const [session, settings] = await Promise.all([currentSession(), listConfig()]);
  if (session === undefined) notFound();

  return (
    <>
      <PageHeader
        title="Global Settings"
        description="Every catalogued product rule. Values resolve brand > plan > region > global, then the catalogued default — so a row here can be shadowed by a narrower one."
      />
      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        emptyMessage="The configuration catalogue is empty."
      />
    </>
  );
}
