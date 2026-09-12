/**
 * Every §40 node with no page of its own.
 *
 * ## One route instead of two hundred stub files
 *
 * Feature map §40 has twenty-eight sections and about two hundred nodes. P31
 * builds Dashboard, Users and System; the rest arrive across TASK-032 through
 * TASK-105. Shipping only what is built would make the console's navigation a
 * lie about the product for a year, and shipping two hundred near-identical
 * "coming soon" files would be two hundred files to delete one at a time.
 *
 * So `src/lib/nav.ts` is the catalogue and this is its renderer. A built
 * section has real files, which Next resolves before reaching a catch-all; an
 * unbuilt one lands here and is told which task owns it.
 *
 * ## A node the catalogue does not know is a 404
 *
 * `notFound()`, not a friendly placeholder. A catch-all that answered "planned"
 * for any URL would turn every typo into a page and make a genuinely missing
 * route impossible to spot — which is exactly the failure this pattern is
 * otherwise prone to.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { PageHeader, Panel } from '@/components/panel';
import { navNodeForSegments, navSectionOf } from '@/lib/nav';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ readonly section: string[] }>;
}): Promise<Metadata> {
  const node = navNodeForSegments((await params).section);
  return { title: node?.label ?? 'Not found' };
}

export default async function PlannedSectionPage({
  params,
}: {
  readonly params: Promise<{ readonly section: string[] }>;
}): Promise<React.JSX.Element> {
  const segments = (await params).section;
  const node = navNodeForSegments(segments);
  if (node === undefined) notFound();

  /*
   * A node that reaches here claiming to be built means a page file is missing
   * — a rename, or a slug that stopped matching a directory. Saying so is far
   * more useful than rendering the placeholder, because the placeholder would
   * make a broken route look like a planned one.
   */
  const misrouted = node.built;
  const section = navSectionOf(node.path);
  const parent = section === undefined || section.path === node.path ? undefined : section;

  return (
    <>
      <PageHeader
        title={node.label}
        description={
          parent === undefined
            ? 'A section of the Super Admin navigation (feature map §40).'
            : `${parent.label} ▸ ${node.label} — feature map §40.`
        }
      />

      <Panel title={misrouted ? 'This page is missing' : `Planned in ${node.task}`}>
        {misrouted ? (
          <p className="text-sm text-foreground-muted">
            The navigation catalogue says <code className="font-mono">{node.path}</code> was built,
            but no page answered for it — so a route file has been renamed or removed. This is a bug
            rather than an unbuilt section.
          </p>
        ) : (
          <div className="space-y-3 text-sm text-foreground-muted">
            <p>
              This section is part of the Super Admin navigation and does not have a console yet.{' '}
              <span className="font-mono">{node.task}</span> builds it — see{' '}
              <code className="font-mono">Pending_Tasks.md</code> for what that task covers.
            </p>
            <p>
              It is listed here rather than hidden so the navigation describes the product rather
              than describing what happens to be finished. Nothing is being withheld from you: the
              screens do not exist yet.
            </p>
          </div>
        )}
      </Panel>
    </>
  );
}
