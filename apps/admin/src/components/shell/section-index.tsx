/**
 * A section's own landing page: its §40 children, as links.
 *
 * Every top-level section in feature map §40 has sub-items, so `/system` and
 * `/users` are real destinations that need to show something. Listing the
 * children from `src/lib/nav.ts` means these pages cannot drift from the
 * sidebar — and an unbuilt child is labelled with its task here for the same
 * reason it is in the sidebar.
 *
 * A child the operator cannot read is shown and marked, not hidden. See
 * `components/shell/sidebar.tsx` for why.
 */

import Link from 'next/link';
import type { Route } from 'next';

import { can, type AdminSession } from '@/lib/operator';
import type { NavSection } from '@/lib/nav';

export function SectionIndex({
  section,
  session,
}: {
  readonly section: NavSection;
  readonly session: AdminSession;
}): React.JSX.Element {
  return (
    <ul className="grid gap-2 sm:grid-cols-2">
      {section.children.map((child) => {
        const readable = child.permission === null || can(session, child.permission);

        return (
          <li key={child.path}>
            <Link
              href={child.path as Route}
              className="flex flex-col gap-1 rounded-card border border-border p-3 hover:bg-surface-muted"
            >
              <span className="flex items-center justify-between gap-2">
                <span className="font-medium">{child.label}</span>
                {child.built ? null : (
                  <span className="font-mono text-xs text-foreground-subtle">{child.task}</span>
                )}
              </span>
              <span className="text-xs text-foreground-muted">
                {child.built
                  ? readable
                    ? (child.permission ?? 'Available to every internal role.')
                    : `Needs ${child.permission ?? 'an internal role'}, which you do not hold.`
                  : `Not built yet — ${child.task} adds it.`}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
