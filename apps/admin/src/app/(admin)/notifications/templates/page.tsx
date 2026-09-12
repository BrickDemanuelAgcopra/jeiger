/**
 * Notifications ▸ Templates (`NOT-1`, feature map §32, §40).
 *
 * Every catalogued trigger, grouped by family, with which channels have copy
 * and which do not. Opening one is the editor.
 *
 * ## Catalogue-first, so an unwritten template is visible
 *
 * The list route joins the catalogue to the table rather than listing rows, so
 * a trigger a deploy added and a seed has not reached appears here at its
 * default. The alternative is a template that is invisible until somebody
 * notices nothing was sent — which is the failure mode this whole console
 * exists to prevent.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Input } from '@jeiger/ui';
import {
  NOTIFICATION_CHANNELS,
  type NotificationChannel,
  type NotificationTemplateDefinition,
} from '@jeiger/contracts';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  categoriesInOrder,
  listTemplates,
  TRIGGERS,
  type AdminTemplate,
} from '@/lib/server/notifications';

export const metadata: Metadata = { title: 'Templates' };

export default async function TemplatesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const locale = one(params['locale']) ?? 'en';

  const templates = await listTemplates();

  /*
   * Indexed by `key:channel` for the locale being shown. A trigger's row for
   * another locale is a different row — adding a translation is adding one —
   * so the summary is honest about being per locale rather than aggregating
   * across them and reporting "written" for a template with only German copy.
   */
  const stored = new Map(
    (templates.ok ? templates.data : [])
      .filter((row) => row.locale === locale)
      .map((row) => [`${row.key}:${row.channel}`, row]),
  );

  return (
    <>
      <PageHeader
        title="Templates"
        description="Every trigger JEIGER can fire, and the copy it sends. The catalogue in packages/contracts is the only place a key exists — this console writes what it says."
      />

      <Panel title="Locale" description="A translation is a separate row with the same key.">
        <form className="flex items-end gap-3">
          <Input
            name="locale"
            label="Locale"
            mono
            defaultValue={locale}
            containerClassName="w-40"
          />
          <Button type="submit" variant="secondary">
            Show
          </Button>
        </form>
      </Panel>

      {!templates.ok ? (
        <Panel title="Templates">
          <ReadNotice reason={templates.reason} />
        </Panel>
      ) : (
        categoriesInOrder().map((category) => {
          const rows = TRIGGERS.filter((definition) => definition.category === category);

          return (
            <Panel
              key={category}
              title={category}
              description={
                category === 'account'
                  ? 'Transactional: these ignore the recipient’s category preference. Suppression still applies.'
                  : 'A recipient’s preference for this family can switch every one of these off.'
              }
            >
              <DataTable
                caption={`Triggers in the ${category} family, and which channels have copy in ${locale}.`}
                empty="No triggers in this family."
                columns={[
                  { key: 'key', header: 'Trigger' },
                  { key: 'description', header: 'What it is' },
                  // One column per channel, from the contract's own list.
                  ...NOTIFICATION_CHANNELS.map((channel) => ({ key: channel, header: channel })),
                ]}
                rows={rows.map((definition) => ({
                  key: definition.key,
                  cells: {
                    key: (
                      <Link
                        className="text-link underline underline-offset-2 font-mono text-xs"
                        href={
                          `/notifications/templates/${encodeURIComponent(definition.key)}?locale=${locale}` as Route
                        }
                      >
                        {definition.key}
                      </Link>
                    ),
                    description: definition.description,
                    ...channelCells(definition, stored),
                  },
                }))}
              />
            </Panel>
          );
        })
      )}
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}

/**
 * A trigger's four channel cells, keyed by channel.
 *
 * Three different facts, three different renderings, and telling them apart is
 * the whole value of this table: a channel this trigger does not use at all, a
 * channel it uses with no copy written, and a channel with copy — enabled or
 * not. A single "off" for the last two would have somebody enable a template
 * whose body is empty.
 */
function channelCells(
  definition: NotificationTemplateDefinition,
  stored: ReadonlyMap<string, AdminTemplate>,
): Record<NotificationChannel, React.ReactNode> {
  return Object.fromEntries(
    NOTIFICATION_CHANNELS.map((channel) => {
      if (!definition.channels.includes(channel)) {
        return [
          channel,
          <span key={channel} className="text-xs text-foreground-subtle">
            —
          </span>,
        ];
      }

      const row = stored.get(`${definition.key}:${channel}`);
      if (row === undefined || !row.stored) {
        return [
          channel,
          <Badge key={channel} mono size="sm" tone="warning">
            no copy
          </Badge>,
        ];
      }

      return [
        channel,
        <Badge key={channel} mono size="sm" tone={row.enabled ? 'success' : 'neutral'}>
          {row.enabled ? `v${row.version}` : 'off'}
        </Badge>,
      ];
    }),
  ) as Record<NotificationChannel, React.ReactNode>;
}
