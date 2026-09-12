/**
 * System (feature map §40 ▸ System).
 *
 * The ten sub-sections §40 lists, all of which P31 builds except Experiments —
 * which the prompt asks for as a placeholder, and which TASK-105 builds along
 * with cohorts and deterministic assignment.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { PageHeader, Panel } from '@/components/panel';
import { SectionIndex } from '@/components/shell/section-index';
import { navSectionOf } from '@/lib/nav';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'System' };

export default async function SystemPage(): Promise<React.JSX.Element> {
  const [section, session] = await Promise.all([
    Promise.resolve(navSectionOf('/system')),
    currentSession(),
  ]);

  // Both are guaranteed by the layout and the catalogue; `notFound` rather than
  // a non-null assertion, because a missing section here would mean `nav.ts`
  // and the route tree had diverged and that is worth surfacing.
  if (section === undefined || session === undefined) notFound();

  return (
    <>
      <PageHeader
        title="System"
        description="Flags, configuration, roles, audit and the platform's own switches — feature map §38."
      />
      <Panel title="Sections">
        <SectionIndex section={section} session={session} />
      </Panel>
    </>
  );
}
