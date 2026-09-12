/**
 * The support dossier, one panel per feature map §38 section.
 *
 * ## `available: false` has three reasons and they must not be merged
 *
 * | reason | what it means | what an agent does |
 * | --- | --- | --- |
 * | `unclaimed` | no module registered this panel yet | nothing; a later task adds it |
 * | `forbidden` | this operator may not see it | ask for the permission |
 * | `failed` | the owning module errored | page whoever owns it |
 *
 * A console that rendered all three as "no data" would have an agent telling a
 * customer their device history is not recorded when in fact the agent is not
 * allowed to see it. That is the single most important thing this component
 * does.
 *
 * ## The data is rendered as JSON, deliberately
 *
 * Each panel's `data` is `unknown` — it is whatever the module that registered
 * the panel returned, and the registry exists precisely so this console does
 * not have to know nine table shapes. A per-panel renderer would be nine
 * renderers that break whenever a module changes its shape, on the screen that
 * most needs to keep working.
 *
 * The typed renderers arrive with the modules: TASK-032 brings verification and
 * subscription, TASK-070 the identity queue. Until then the honest presentation
 * is the payload, formatted and escaped. It is read as text — React escapes it
 * — which matters because this is a customer's own data on a privileged screen.
 */

import { Badge } from '@jeiger/ui';

import {
  SUPPORT_SECTION_LABELS,
  unavailableReason,
  type SupportDossier,
} from '@/lib/server/support';

export function DossierPanels({
  dossier,
}: {
  readonly dossier: SupportDossier;
}): React.JSX.Element {
  return (
    <div className="space-y-4">
      {dossier.panels.map((panel) => (
        <section key={panel.section} className="border-t border-border pt-3">
          <header className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-medium">
              {SUPPORT_SECTION_LABELS[panel.section] ?? panel.section}
            </h3>
            {panel.available ? null : (
              <Badge
                mono
                size="sm"
                tone={
                  panel.reason === 'failed'
                    ? 'danger'
                    : panel.reason === 'forbidden'
                      ? 'warning'
                      : 'neutral'
                }
              >
                {panel.reason ?? 'unavailable'}
              </Badge>
            )}
          </header>

          {panel.available ? (
            <pre className="mt-2 overflow-x-auto rounded-card bg-surface-sunken p-3 font-mono text-xs whitespace-pre-wrap break-all">
              {format(panel.data)}
            </pre>
          ) : (
            <p className="mt-1 text-sm text-foreground-muted">{unavailableReason(panel.reason)}</p>
          )}
        </section>
      ))}

      {dossier.panels.length === 0 ? (
        <p className="text-sm text-foreground-muted">
          No module has registered a support panel. The registry is built from whatever the process
          instantiated, so an empty dossier means the panels&rsquo; owning modules are not loaded —
          not that this account has no history.
        </p>
      ) : null}
    </div>
  );
}

function format(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return '(unrenderable)';
  }
}
