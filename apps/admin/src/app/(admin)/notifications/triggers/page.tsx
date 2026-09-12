/**
 * Notifications ▸ Triggers (`NOT-1`, feature map §32, §40).
 *
 * The catalogue itself: every key JEIGER can fire, what supplies it, which
 * channels it fans out to, and which variables it must carry.
 *
 * ## This screen has no controls, and that is the whole point
 *
 * A trigger key is **code**. Something in `apps/api` calls
 * `NotificationsService.trigger({templateKey: 'account.verification', …})`, and
 * a console able to add or remove a key would be a console able to name a
 * trigger nothing fires, or to remove one that is still being fired. Adding one
 * is a catalogue entry, then a seeded row, then copy written on the Templates
 * screen — three steps, of which this console owns the third.
 *
 * ## It doubles as the category manager
 *
 * A category is not its own table: it is the `category` field of a catalogue
 * entry, and it is what a recipient's preferences are keyed by. So "manage
 * categories" means "see which triggers a preference switches off", which is
 * this screen grouped by family — and the Account family is the one that
 * ignores the preference entirely, which is worth seeing next to the rest.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';

import { PageHeader, Panel } from '@/components/panel';
import { DataTable } from '@/components/table';
import { categoriesInOrder, templatesInCategory, TRIGGERS } from '@/lib/server/notifications';

export const metadata: Metadata = { title: 'Triggers' };

export default function TriggersPage(): React.JSX.Element {
  const categories = categoriesInOrder();

  return (
    <>
      <PageHeader
        title="Triggers"
        description="Every notification JEIGER can send, as the catalogue declares it. Read-only: a key is code, because something has to fire it."
        actions={<Badge mono size="sm">{`${TRIGGERS.length} keys`}</Badge>}
      />

      <Panel title="Categories and what they switch off">
        <p className="text-sm text-foreground-muted">
          A category is the family a trigger belongs to, and it is what a recipient&rsquo;s
          notification preferences are keyed by — so switching off{' '}
          <span className="font-mono">events</span> switches off every trigger in that family, on
          every channel. <strong>Account is the exception</strong>: those are marked{' '}
          <span className="font-mono">transactional</span> and ignore the preference, because a
          verification link somebody has opted out of is an account they cannot recover. Suppression
          — a bounce, a complaint, an unsubscribe — always wins, including over transactional.
        </p>
        <ul className="flex flex-wrap gap-2 pt-3">
          {categories.map((category) => (
            <li key={category}>
              <Badge mono size="sm" tone={category === 'account' ? 'uv' : 'neutral'}>
                {`${category} · ${templatesInCategory(category).length}`}
              </Badge>
            </li>
          ))}
        </ul>
      </Panel>

      {categories.map((category) => (
        <Panel key={category} title={category}>
          <DataTable
            caption={`Triggers in the ${category} family, with the channels each fans out to and the variables it must supply.`}
            empty="No triggers in this family."
            columns={[
              { key: 'key', header: 'Key' },
              { key: 'what', header: 'What it is' },
              { key: 'channels', header: 'Channels' },
              { key: 'variables', header: 'Variables', mono: true },
              { key: 'flags', header: '' },
              { key: 'source', header: 'Source' },
            ]}
            rows={[...templatesInCategory(category)].map((definition) => ({
              key: definition.key,
              cells: {
                key: (
                  <Link
                    className="text-link underline underline-offset-2 font-mono text-xs"
                    href={`/notifications/templates/${encodeURIComponent(definition.key)}` as Route}
                  >
                    {definition.key}
                  </Link>
                ),
                what: definition.description,
                channels: (
                  <span className="flex flex-wrap gap-1.5">
                    {definition.channels.map((channel) => (
                      <Badge key={channel} mono size="sm">
                        {channel}
                      </Badge>
                    ))}
                  </span>
                ),
                variables:
                  definition.variables.length === 0 ? '—' : definition.variables.join(', '),
                flags: (
                  <span className="flex flex-wrap gap-1.5">
                    {definition.transactional ? (
                      <Badge mono size="sm" tone="uv">
                        transactional
                      </Badge>
                    ) : null}
                    {definition.placeholder ? (
                      <Badge mono size="sm" tone="warning">
                        placeholder
                      </Badge>
                    ) : null}
                  </span>
                ),
                source: definition.source,
              },
            }))}
          />
        </Panel>
      ))}

      <Panel title="Adding one">
        <p className="text-sm text-foreground-muted">
          Three steps, and this console owns the last: a catalogue entry in{' '}
          <span className="font-mono">packages/contracts/src/notification-templates.ts</span>, a row
          seeded <strong>off and empty</strong> by{' '}
          <span className="font-mono">insertTemplateDefaults</span>, and then copy written on the
          Templates screen. A trigger with no copy logs{' '}
          <span className="font-mono">no_template</span> rather than sending nothing silently — so
          &ldquo;why did this person not get it&rdquo; is always answerable from{' '}
          <span className="font-mono">notification_log</span>.
        </p>
      </Panel>
    </>
  );
}
