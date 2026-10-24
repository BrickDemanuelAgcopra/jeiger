/**
 * The configuration console, pointed at a slice of the catalogue.
 *
 * ## Four §40 sections are one screen
 *
 * Global Settings, Security, Cron and Maintenance are all "edit these
 * configuration rows" — feature map §38's first row is one enormous list that
 * ends "…maintenance mode, API versions, cron jobs, file uploads, security",
 * and every item on it is a `config` key with a catalogued schema, a default
 * and a scope.
 *
 * Building four screens that each wrote one prefix would be four places for the
 * audit call, the scope field and the validator to be forgotten. So this is the
 * screen and the pages pass a prefix; a key added to the catalogue next month
 * appears under the right heading with no change here.
 *
 * ## Grouped by prefix, in catalogue order
 *
 * `packages/contracts/src/config-keys.ts` groups related rules together — the
 * RPS block, the event block, the security block — and that order is more
 * useful than alphabetical for somebody looking for "the other timeout near
 * this one".
 */

import { CsrfField } from '@/components/csrf-field';
import { ConfigSettingRow } from '@/components/config/config-setting';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { groupByPrefix, underPrefix, type ConfigSetting } from '@/lib/server/config';
import type { ReadResult } from '@/lib/server/read';

export function SettingsScreen({
  settings,
  canEdit,
  prefixes,
  keys,
  emptyMessage,
}: {
  readonly settings: ReadResult<ConfigSetting[]>;
  readonly canEdit: boolean;
  /**
   * Dotted prefixes to show. Omit for the whole catalogue.
   *
   * A prefix rather than a hand-kept list of keys, because the catalogue names
   * its own families: `security.password_min_length` belongs on the Security
   * screen because of what it is called, and a key added tomorrow with the same
   * prefix belongs there too without anybody being told.
   */
  readonly prefixes?: readonly string[];
  /**
   * Exact keys to show, in this order — P74. For a console that explains the
   * rules one feature reads, where a family prefix is too wide (`dating.`
   * holds the feed, Spotlight and the Date Mode effects) or too narrow (the
   * People Feed also reads `quota.reset_timezone`). Takes precedence over
   * {@link prefixes}; a key the catalogue does not hold is simply absent, and
   * `test/unit/dating-consoles.test.ts` keeps the lists that use this honest.
   */
  readonly keys?: readonly string[];
  readonly emptyMessage: string;
}): React.JSX.Element {
  if (!settings.ok) {
    return (
      <Panel title="Settings">
        <ReadNotice reason={settings.reason} />
      </Panel>
    );
  }

  const scoped =
    keys !== undefined
      ? keys.flatMap((key) => settings.data.filter((setting) => setting.key === key))
      : prefixes === undefined
        ? settings.data
        : prefixes.flatMap((prefix) => underPrefix(settings.data, prefix));

  if (scoped.length === 0) {
    return (
      <Panel title="Settings">
        <EmptyNotice>{emptyMessage}</EmptyNotice>
      </Panel>
    );
  }

  const groups = [...groupByPrefix(scoped)];
  // A slice sits beside what it decides, so a save there re-renders the page;
  // the whole catalogue (Global Settings) is only rows and must not (TASK-161).
  const slice = keys !== undefined || prefixes !== undefined;

  return (
    <>
      {canEdit ? null : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.config.read</span> and not{' '}
          <span className="font-mono">permission.config.edit</span>, so values are shown and no
          editors are offered.
        </output>
      )}

      {groups.map(([prefix, entries]) => (
        <Panel key={prefix} title={prefix} description={`${entries.length} keys.`}>
          <div>
            {entries.map((setting) => (
              <ConfigSettingRow
                key={setting.key}
                setting={setting}
                canEdit={canEdit}
                csrfField={<CsrfField />}
                refreshesPage={slice}
              />
            ))}
          </div>
        </Panel>
      ))}
    </>
  );
}
