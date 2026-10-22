/**
 * A navigation menu the CMS published, as this viewer sees it (P90b · `CMS-1`;
 * ADR-116 §3, PRD §12 q733).
 *
 * Which items are here was decided by the API — `cmsVisibleTo` over the
 * session, the plan, the edge's country and the flags — so this component
 * draws what it was given and decides nothing. There is no "Pro menu" and no
 * plan name anywhere in this app: a Pro link is an item whose rule names a
 * plan id.
 *
 * One level of nesting (`CmsNavItemSchema`): a parent with children is a
 * `<details>` disclosure, which opens with a keyboard and without JavaScript,
 * and whose first entry is the parent's own link so it stays reachable.
 *
 * `icon` is a name each client maps onto its own set and draws nothing for a
 * name it does not know. This app ships no icon set for the CMS yet, so every
 * name is one it does not know — the label carries the item either way.
 */

import type { CmsNavNode } from '@jeiger/contracts';
import { appHeaderLinkClass } from '@jeiger/ui';

import { CmsLink } from '@/components/cms/cms-link';

const LINK = 'underline-offset-4 hover:underline';

/**
 * The header's items, inline, in `AppHeader`'s own link look (TASK-117c). A CMS
 * item cannot know whether it is the current page, so none claims to be.
 */
export function CmsHeaderNav({
  items,
}: {
  readonly items: readonly CmsNavNode[];
}): React.JSX.Element {
  return (
    <ul className="flex flex-wrap items-center gap-1">
      {items.map((item) => (
        <li key={item.id}>
          {item.children.length === 0 ? (
            <CmsLink href={item.href} className={appHeaderLinkClass(false)}>
              {item.label}
            </CmsLink>
          ) : (
            <details className="relative">
              <summary className={`cursor-pointer ${appHeaderLinkClass(false)}`}>
                {item.label}
              </summary>
              <ul className="absolute z-20 mt-2 flex min-w-40 flex-col gap-2 rounded-card border border-border-strong bg-surface p-3 inset-shadow-edge shadow-float">
                <li>
                  <CmsLink href={item.href} className={LINK}>
                    {item.label}
                  </CmsLink>
                </li>
                {item.children.map((child) => (
                  <li key={child.id}>
                    <CmsLink href={child.href} className={LINK}>
                      {child.label}
                    </CmsLink>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The footer's items: a parent with children is a column headed by its own link. */
export function CmsFooterNav({
  items,
}: {
  readonly items: readonly CmsNavNode[];
}): React.JSX.Element {
  const columns = items.filter((item) => item.children.length > 0);
  const loose = items.filter((item) => item.children.length === 0);

  return (
    <div className="flex flex-col gap-6">
      {columns.length === 0 ? null : (
        <div className="grid grid-cols-2 gap-6 sm:grid-cols-4">
          {columns.map((column) => (
            <div key={column.id} className="flex flex-col gap-2">
              <CmsLink href={column.href} className={`font-semibold ${LINK}`}>
                {column.label}
              </CmsLink>
              <ul className="flex flex-col gap-1">
                {column.children.map((child) => (
                  <li key={child.id}>
                    <CmsLink href={child.href} className={LINK}>
                      {child.label}
                    </CmsLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      {loose.length === 0 ? null : (
        <ul className="flex flex-wrap gap-x-4 gap-y-1">
          {loose.map((item) => (
            <li key={item.id}>
              <CmsLink href={item.href} className={LINK}>
                {item.label}
              </CmsLink>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
