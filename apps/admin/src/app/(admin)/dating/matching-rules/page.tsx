/**
 * Dating ▸ Matching Rules (`DATE-4`; feature map §15 "Rules engine,
 * `match.default_expiry_hours`, `match.extend_hours`, `match.extend_limit`,
 * entitlements"; P74).
 *
 * `GET /admin/dating/match-rules` — the timers, the first-move table, the two
 * grants and (P87c) Instant Match's event access rules, as the matcher resolves
 * them — then the `match.*` and `dating.*` rows through
 * the one config editor. **A change applies to the next match**: the expiry is
 * computed when a match is created (`matchExpiresAt`), so a running timer keeps
 * the value it started with; P74's acceptance proves a new match gets the new
 * value (`e2e/dating.spec.ts`).
 *
 * Below it, the match chat's safety and extras — Review Before You Send and
 * the GIF, voice-note and Question Game rows P71 left to this task. §40 gives
 * them no node (Social ▸ Messages and AI ▸ Safety Models are TASK-095's), and
 * the match chat is where a dater meets them (PRD §12 q446).
 */

import type { Metadata } from 'next';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import {
  EditorLink,
  Facts,
  FlagStates,
  GrantList,
  Key,
  RuleSettings,
  StoredRows,
  json,
} from '@/components/dating/rule-panels';
import { DATING_CONSOLES } from '@/lib/dating-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { matchRules } from '@/lib/server/dating';
import { listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Matching Rules' };

export default async function MatchingRulesPage(): Promise<React.JSX.Element> {
  const [session, rules, settings, flags] = await Promise.all([
    currentSession(),
    matchRules(),
    listConfig(),
    listFlags(),
  ]);
  const canEdit = can(session, 'permission.config.edit');

  return (
    <>
      <PageHeader
        title="Matching Rules"
        description="What a match becomes — from a mutual like or from a code scanned at an event: how long the first move may take, how far it can be extended, who moves first, and what the match chat allows."
      />

      <Panel title="As the matcher resolves it" description="GET /admin/dating/match-rules.">
        {rules.ok ? (
          <div className="space-y-4">
            <Facts
              items={[
                ['A new match expires after (hours)', String(rules.data.timers.defaultExpiryHours)],
                ['An extension adds (hours)', String(rules.data.timers.extendHours)],
                [
                  'Timers pause when Date Mode is off',
                  rules.data.timers.pausedWhenModeOff ? 'yes' : 'no',
                ],
                [
                  'Chats stay writable when Date Mode is off',
                  rules.data.timers.chatsWritableWhenModeOff ? 'yes' : 'no',
                ],
              ]}
            />
            <p className="text-xs text-foreground-muted" data-testid="expiry-note">
              The expiry is fixed when the match is created: a change here applies to the next
              match, never to a timer already running.
            </p>
            <section className="space-y-1.5" aria-labelledby="extend-limit">
              <h3 id="extend-limit" className="text-sm font-medium">
                Extensions per match — <Key>{rules.data.timers.extendLimit.key}</Key>
              </h3>
              <StoredRows
                rows={rules.data.timers.extendLimit.rows}
                none="No row — every extension is refused until one is written."
              />
            </section>
            <section className="space-y-1.5" aria-labelledby="expiring-notice">
              <h3 id="expiring-notice" className="text-sm font-medium">
                &ldquo;Expiring soon&rdquo; notice —{' '}
                <Key>{rules.data.timers.expiringNoticeHours.key}</Key>
              </h3>
              <StoredRows
                rows={rules.data.timers.expiringNoticeHours.rows}
                none="No row — no expiring notice is sent."
              />
            </section>
            <section className="space-y-1.5" aria-labelledby="first-move">
              <h3 id="first-move" className="text-sm font-medium">
                Who moves first — <Key>{rules.data.firstMove.key}</Key>
              </h3>
              {rules.data.firstMove.rules.rules.length === 0 ? (
                <p className="text-sm text-foreground-muted">
                  No rule: either person may move first. The gender and orientation option lists a
                  rule would name ship empty (PRD §12 q381).
                </p>
              ) : (
                <ol className="list-decimal space-y-0.5 pl-5 font-mono text-xs">
                  {rules.data.firstMove.rules.rules.map((rule) => (
                    <li key={json(rule)}>{json(rule)}</li>
                  ))}
                </ol>
              )}
              <p className="text-xs text-foreground-muted">
                Reads the profile answers{' '}
                {rules.data.firstMove.inputs.map((input, index) => (
                  <span key={input}>
                    {index === 0 ? '' : ', '}
                    <Key>{input}</Key>
                  </span>
                ))}
                , evaluated both ways and stored on the match when it is made. An Opening Move lifts
                the rule while <Key>{rules.data.firstMove.openingMovesFlag}</Key> is on.
              </p>
            </section>
            <section className="space-y-1.5" aria-labelledby="instant-match">
              <h3 id="instant-match" className="text-sm font-medium">
                Instant Match at an event — <Key>{rules.data.instantMatch.key}</Key>
              </h3>
              <Facts
                items={[
                  [
                    'Kinds it runs at',
                    rules.data.instantMatch.rules.eventTypes.join(', ') || 'none',
                  ],
                  [
                    'Scanning opens before the start (minutes)',
                    String(rules.data.instantMatch.rules.opensBeforeMinutes),
                  ],
                  [
                    'and closes after the end (minutes)',
                    String(rules.data.instantMatch.rules.closesAfterMinutes),
                  ],
                ]}
              />
              <StoredRows
                rows={rules.data.instantMatch.rows}
                none="No row — the shipped kinds and window apply."
              />
              <p className="text-xs text-foreground-muted" data-testid="instant-match-note">
                An attendee shows a single-use code and another attendee scans it; a match opens
                when both are in Date Mode and both are on the event&rsquo;s attendee list. It
                writes no like. The switch is the <Key>{rules.data.instantMatch.flagKey}</Key> flag
                below — §29 sells no tier, so there is no entitlement to grant (PRD §12 q543).
              </p>
            </section>
          </div>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>

      <FlagStates flags={DATING_CONSOLES['matching-rules'].flags} result={flags} />
      <GrantList grants={DATING_CONSOLES['matching-rules'].grants}>
        <Key>dating.extend</Key> adds <Key>match.extend_hours</Key> up to the limit;{' '}
        <Key>dating.rematch</Key> reopens an expired match.
      </GrantList>
      <RuleSettings console="matching-rules" settings={settings} canEdit={canEdit} />

      <Panel title="Match chat: safety and extras">
        <p className="text-sm text-foreground-muted">
          Review Before You Send scores the sender&rsquo;s own words — a message, a custom question,
          a Note — with the <Key>messaging.review_prompt_key</Key> prompt (edited through{' '}
          <Key>/admin/ai/prompts</Key>; the AI console is TASK-095&rsquo;s) before anything is
          written. <Key>messaging.review_rules</Key> is per region: its thresholds ship unset, and
          with none set the model is never asked. GIFs, voice notes and the Question Game are each
          behind their flag; the questions are the{' '}
          <EditorLink href="/profiles/prompts-opening-moves?catalog=question_game">
            question_game catalogue
          </EditorLink>
          . These rows govern every chat, not only a match&rsquo;s; they are here because §40 has no
          chat console yet (PRD §12 q446).
        </p>
      </Panel>
      <FlagStates title="Chat flags" flags={DATING_CONSOLES['match-chat'].flags} result={flags} />
      <RuleSettings console="match-chat" settings={settings} canEdit={canEdit} />
    </>
  );
}
