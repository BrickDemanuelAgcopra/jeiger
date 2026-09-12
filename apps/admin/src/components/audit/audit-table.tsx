/**
 * The audit log, with both sides of every change (`CFG-2`, feature map §38).
 *
 * ## The diff is rendered as text, always
 *
 * `before` and `after` hold whatever an administrator typed into a config
 * editor or a targeting rule. Rendering either as markup would make this the
 * one place in the platform where stored input is interpreted — on the surface
 * with the most privilege, read by the people least able to afford a surprise.
 * `formatAuditValue` returns a string and React escapes it.
 *
 * ## Unchanged keys are still shown
 *
 * A flag's record has four fields and a change usually touches one. Hiding the
 * other three would make "state: rollout" look like the whole of what the row
 * says, when an auditor's actual question is often "and what was the targeting
 * at the time?". They are dimmed rather than dropped.
 *
 * ## A `<details>` per row, not a modal
 *
 * The summary line is what somebody scans; the diff is what they open. A native
 * disclosure keeps that keyboard-operable and printable with no JavaScript at
 * all, which matters for a screen whose output is regularly pasted into a
 * ticket.
 */

import type { AuditEntry } from '@jeiger/contracts';

import { TableScroll } from '@/components/panel';
import { auditDiff, formatAuditValue, type AuditChange } from '@/lib/audit-diff';

export function AuditTable({
  entries,
}: {
  readonly entries: readonly AuditEntry[];
}): React.JSX.Element {
  return (
    <TableScroll>
      <table className="w-full text-sm">
        <caption className="sr-only">
          Administrative actions, newest first, with the value before and after each change.
        </caption>
        <thead>
          <tr className="text-left text-foreground-muted">
            <th scope="col" className="py-2 pr-4 font-medium">
              When
            </th>
            <th scope="col" className="py-2 pr-4 font-medium">
              Action
            </th>
            <th scope="col" className="py-2 pr-4 font-medium">
              Entity
            </th>
            <th scope="col" className="py-2 pr-4 font-medium">
              Operator
            </th>
            <th scope="col" className="py-2 font-medium">
              Change
            </th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.id} className="border-t border-border align-top">
              <td className="py-2 pr-4 font-mono text-xs whitespace-nowrap">
                <time dateTime={entry.at}>{entry.at.replace('T', ' ').replace('Z', '')}</time>
              </td>
              <td className="py-2 pr-4 font-mono text-xs">{entry.action}</td>
              <td className="py-2 pr-4 font-mono text-xs break-all">
                {entry.entityType}
                {entry.entityId === null ? '' : ` · ${entry.entityId}`}
              </td>
              <td className="py-2 pr-4 font-mono text-xs">
                {/*
                 * `null` is a change the platform made rather than a person —
                 * a seeded row. Saying "system" is clearer than an empty cell,
                 * which reads as missing data.
                 */}
                {entry.actorId ?? 'system'}
              </td>
              <td className="py-2">
                <Diff before={entry.before} after={entry.after} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

function Diff({
  before,
  after,
}: {
  readonly before: unknown;
  readonly after: unknown;
}): React.JSX.Element {
  const rows = auditDiff(before, after);
  const changed = rows.filter((row) => row.change !== 'unchanged');

  return (
    <details>
      <summary className="cursor-pointer text-xs text-foreground-muted">
        {changed.length === 0
          ? 'no field changed'
          : changed.map((row) => (row.path.length === 0 ? 'value' : row.path)).join(', ')}
      </summary>
      <table className="mt-2 w-full text-xs">
        <thead>
          <tr className="text-left text-foreground-subtle">
            <th scope="col" className="pr-3 font-normal">
              Field
            </th>
            <th scope="col" className="pr-3 font-normal">
              Before
            </th>
            <th scope="col" className="font-normal">
              After
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.path.length === 0 ? '(value)' : row.path}
              className={row.change === 'unchanged' ? 'text-foreground-subtle' : ''}
            >
              <th scope="row" className="pr-3 text-left font-mono font-normal align-top">
                {row.path.length === 0 ? '(value)' : row.path}
                <ChangeMark change={row.change} />
              </th>
              <td className="pr-3 align-top">
                <pre className="font-mono whitespace-pre-wrap break-all">
                  {formatAuditValue(row.before)}
                </pre>
              </td>
              <td className="align-top">
                <pre className="font-mono whitespace-pre-wrap break-all">
                  {formatAuditValue(row.after)}
                </pre>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

/**
 * What happened to one field, in words.
 *
 * A colour alone would fail WCAG 1.4.1 (Use of Colour) and would be invisible
 * to a screen reader, which is the reader most likely to be working through a
 * log rather than glancing at one.
 */
function ChangeMark({ change }: { readonly change: AuditChange }): React.JSX.Element | null {
  if (change === 'unchanged') return null;
  return <span className="ml-2 text-foreground-subtle">({change})</span>;
}
