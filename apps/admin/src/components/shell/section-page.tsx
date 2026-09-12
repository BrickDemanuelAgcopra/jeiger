/**
 * A §40 section's landing page.
 *
 * `/businesses`, `/content`, `/locations` and the rest are real destinations —
 * the sidebar links them and an operator lands on them — and each one is a
 * heading plus {@link SectionIndex}. P31 wrote that out twice, for `/users` and
 * `/system`; nine more copies would be nine files whose only difference is a
 * string.
 *
 * The description is per section because it is the one thing that cannot be
 * derived: it says what this part of the console is *for*, which the §40 label
 * alone does not.
 */

import { notFound } from 'next/navigation';

import { PageHeader, Panel } from '@/components/panel';
import { SectionIndex } from '@/components/shell/section-index';
import { navSectionOf } from '@/lib/nav';
import { currentSession } from '@/lib/server/roles';

export async function SectionPage({
  path,
  description,
}: {
  /** The section's own path, as `lib/nav.ts` derives it. */
  readonly path: string;
  readonly description: React.ReactNode;
}): Promise<React.JSX.Element> {
  const [section, session] = await Promise.all([
    Promise.resolve(navSectionOf(path)),
    currentSession(),
  ]);

  /*
   * Both are guaranteed — the layout establishes the session and the catalogue
   * the section — so this is a divergence check rather than a code path anybody
   * expects to take. `notFound()` rather than a non-null assertion, because a
   * missing section here means `nav.ts` and the route tree have drifted and
   * that is worth surfacing.
   */
  if (section === undefined || session === undefined) notFound();

  return (
    <>
      <PageHeader title={section.label} description={description} />
      <Panel title="Sections">
        <SectionIndex section={section} session={session} />
      </Panel>
    </>
  );
}
