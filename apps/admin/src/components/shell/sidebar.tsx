'use client';

/**
 * The §40 navigation tree.
 *
 * A Client Component for one reason: `usePathname` decides which section is
 * open and which node is current. Everything it renders comes from
 * `src/lib/nav.ts`, which is a plain data module with no server imports, so
 * crossing the boundary costs nothing.
 *
 * ## Every section is listed, including the ones this task did not build
 *
 * An unbuilt section is rendered with the task that will build it rather than
 * hidden. A console whose navigation grew over a year would otherwise be a
 * console nobody could plan against — and the alternative, a sidebar showing
 * ten of twenty-eight sections, tells an operator nothing about whether the
 * missing eighteen are coming or forbidden.
 *
 * ## A section the operator cannot read is dimmed, never hidden
 *
 * `can(session, node.permission)` decides the styling and the `title`, and that
 * is all it decides. Hiding it would answer "why can't I see Money?" with
 * silence; showing it greyed answers it with the permission's own name, which
 * is what somebody asks their manager for.
 *
 * The exception is an impersonated session, where `can()` is false for
 * everything — there the layout renders the banner instead of this, so the
 * question does not arise.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { usePathname } from 'next/navigation';

import { can, type AdminSession } from '@/lib/operator';
import { DASHBOARD_PATH, NAV_SECTIONS, type NavNode } from '@/lib/nav';

export function Sidebar({ session }: { readonly session: AdminSession }): React.JSX.Element {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Super Admin sections"
      className="flex h-full flex-col gap-1 overflow-y-auto p-3"
    >
      {NAV_SECTIONS.map((section) => {
        const open = isUnder(pathname, section.path);
        const readable = section.permission === null || can(session, section.permission);

        return (
          <div key={section.path}>
            <NavLink node={section} current={pathname === section.path} readable={readable} bold />
            {open && section.children.length > 0 ? (
              <ul className="mb-2 ml-3 border-l border-border pl-2">
                {section.children.map((child) => (
                  <li key={child.path}>
                    <NavLink
                      node={child}
                      current={pathname === child.path}
                      readable={child.permission === null || can(session, child.permission)}
                    />
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        );
      })}
    </nav>
  );
}

function NavLink({
  node,
  current,
  readable,
  bold = false,
}: {
  readonly node: NavNode;
  readonly current: boolean;
  readonly readable: boolean;
  readonly bold?: boolean;
}): React.JSX.Element {
  const title = [
    node.built ? undefined : `Planned in ${node.task}`,
    readable ? undefined : `Needs ${node.permission ?? 'an internal role'}`,
  ]
    .filter((part) => part !== undefined)
    .join(' · ');

  return (
    <Link
      /*
       * `src/lib/nav.ts` derives every path from the §40 label and
       * `test/unit/nav.test.ts` asserts the catalogue against the document, so
       * the set of paths is checked — by a test rather than by the compiler,
       * which cannot know that a catch-all route resolves them.
       */
      href={node.path as Route}
      aria-current={current ? 'page' : undefined}
      title={title.length === 0 ? undefined : title}
      className={[
        'flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm',
        bold ? 'font-medium' : '',
        current
          ? 'bg-surface-muted text-foreground'
          : 'text-foreground-muted hover:bg-surface-muted',
        readable ? '' : 'opacity-60',
      ]
        .filter((part) => part.length > 0)
        .join(' ')}
    >
      <span className="truncate">{node.label}</span>
      {node.built ? null : (
        /*
         * The task, not a generic "soon". An operator who reads TASK-055 can
         * find it in `Pending_Tasks.md` and see what it covers; "coming soon"
         * is the same sentence for every one of two hundred nodes.
         */
        <span className="shrink-0 font-mono text-[0.65rem] text-foreground-subtle">
          {node.task.replace('TASK-', 'T')}
        </span>
      )}
    </Link>
  );
}

/** The dashboard is only "under" itself; every other section owns its subtree. */
function isUnder(pathname: string, sectionPath: string): boolean {
  if (sectionPath === DASHBOARD_PATH) return pathname === DASHBOARD_PATH;
  return pathname === sectionPath || pathname.startsWith(`${sectionPath}/`);
}
