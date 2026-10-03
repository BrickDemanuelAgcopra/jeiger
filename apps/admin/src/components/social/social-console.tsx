/**
 * The body every Social screen and Content ▸ Comments share (P95 · TASK-095).
 *
 * Three panels, drawn from one row of `SOCIAL_CONSOLES`: the flags that switch
 * the feature on (read-only; System ▸ Feature Flags edits them), the open trust
 * cases about that kind of thing (read-only; the Moderation Queue decides
 * them), and the config rows through the one config editor. The page supplies
 * the sentence that explains what the rules mean.
 *
 * ## Cases, not content
 *
 * A case row names its subject as a type and an id and nothing else. That is
 * the whole of what this console shows about a message or a comment: reading
 * one is the case's own page, and reading a *conversation* is the Support
 * Console's audited, reason-bearing read — never a list here.
 */

import type { CaseEntityType } from '@jeiger/contracts';

import { SettingsScreen } from '@/components/config/settings-screen';
import { EditorLink, FlagStates } from '@/components/dating/rule-panels';
import { Panel, ReadNotice } from '@/components/panel';
import { CaseTable } from '@/components/trust/case-table';
import { can } from '@/lib/operator';
import { SOCIAL_CONSOLES, type SocialConsoleName } from '@/lib/social-consoles';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';
import { listCases } from '@/lib/server/trust';

/** How a case subject reads in a panel title. */
const CASE_NOUNS: Readonly<Partial<Record<CaseEntityType, string>>> = {
  message: 'messages',
  user: 'accounts',
  comment: 'event comments',
  discussion: 'group discussions',
  call: 'calls',
};

export async function SocialConsole({
  name,
}: {
  readonly name: SocialConsoleName;
}): Promise<React.JSX.Element> {
  const rules = SOCIAL_CONSOLES[name];
  const [session, settings, flags, ...cases] = await Promise.all([
    currentSession(),
    listConfig(),
    listFlags(),
    ...rules.cases.map((entityType) => listCases({ entityType, limit: 25 })),
  ]);

  return (
    <>
      <FlagStates flags={rules.flags} result={flags} />

      {rules.cases.map((entityType, index) => {
        const result = cases[index];
        const noun = CASE_NOUNS[entityType] ?? entityType;
        return (
          <Panel
            key={entityType}
            title={`Open cases about ${noun}`}
            description={
              <>
                Read only — a case is decided on the{' '}
                <EditorLink href="/trust-safety/moderation-queue">Moderation Queue</EditorLink>,
                which is where each row below opens.
              </>
            }
          >
            {result === undefined ? null : result.ok ? (
              <CaseTable
                cases={result.data.items}
                caption={`Open trust cases whose subject is a ${entityType}`}
                empty={`No open case about ${noun}.`}
              />
            ) : (
              <ReadNotice reason={result.reason} />
            )}
          </Panel>
        );
      })}

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={rules.keys}
        emptyMessage="None of this screen's rows are in the catalogue this API serves."
      />
    </>
  );
}
