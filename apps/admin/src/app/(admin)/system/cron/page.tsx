/**
 * System ▸ Cron (feature map §38 "cron jobs", §40).
 *
 * `cron.schedules` is a record of job name to cron expression, and it ships
 * **empty by design**: a schedule belongs to the job, and the jobs arrive with
 * the workers that own them. The key exists so those tasks have somewhere to
 * put a schedule that is not a constant in code.
 *
 * So this screen is the editor for that one key plus an honest statement of
 * what it cannot yet show — the *runs*. There is no job-execution table, so
 * "last run" and "next run" would have to be invented, and a cron console that
 * invented a last-run time would be the worst possible thing for the operator
 * who came here to find out whether a job fired.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { PageHeader, Panel } from '@/components/panel';
import { SettingsScreen } from '@/components/config/settings-screen';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Cron' };

export default async function CronPage(): Promise<React.JSX.Element> {
  const [session, settings] = await Promise.all([currentSession(), listConfig()]);
  if (session === undefined) notFound();

  return (
    <>
      <PageHeader
        title="Cron"
        description="Scheduled background work, as configuration. A schedule here is what the owning worker reads at boot."
      />

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        prefixes={['cron.']}
        emptyMessage="No cron keys are catalogued."
      />

      <Panel title="Runs are not recorded yet">
        <p className="text-sm text-foreground-muted">
          Nothing writes a job-execution row, so there is no last run, no next run and no failure
          count to show — and inventing one would answer the exact question somebody opens this page
          to ask, wrongly. Queue depth and job outcomes become visible with the Prometheus and
          Grafana work in <span className="font-mono">TASK-040</span>; BullMQ&rsquo;s own retry and
          dead-letter policy already applies to every job enqueued through{' '}
          <span className="font-mono">QueueService.add()</span>.
        </p>
      </Panel>
    </>
  );
}
