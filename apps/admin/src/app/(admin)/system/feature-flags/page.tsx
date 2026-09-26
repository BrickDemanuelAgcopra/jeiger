/**
 * System ▸ Feature Flags (`FLAG-1`, feature map §37, §40).
 *
 * P31's first acceptance criterion lives here: toggling a flag must change what
 * the **public** `/flags/evaluate` answers. This page reads both — the rules
 * from `/admin/flags` and the resolution from `/flags/evaluate` — and shows them
 * side by side precisely because they disagree in the normal case: a flag in
 * `rollout` at 10% is off for most people and on for some, and both facts are
 * true.
 *
 * ## Every catalogued flag is listed, not only the ones with rows
 *
 * `packages/contracts/src/flag-keys.ts` is the only place a flag key exists, and
 * a key with no `feature_flags` row resolves from its shipped default — off.
 * Listing only stored flags would hide every flag nobody has made a decision
 * about yet, which is most of them and exactly the set somebody is looking for.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { CsrfField } from '@/components/csrf-field';
import { FlagRow } from '@/components/flags/flag-row';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import Link from 'next/link';

import { can } from '@/lib/operator';
import { earlyAccessFlagKeys } from '@/lib/value-driver-consoles';
import { evaluateFlags, listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Feature Flags' };

export default async function FeatureFlagsPage(): Promise<React.JSX.Element> {
  const [session, flags, resolved] = await Promise.all([
    currentSession(),
    listFlags(),
    evaluateFlags(),
  ]);

  if (session === undefined) notFound();
  const canEdit = can(session, 'permission.flag.edit');

  return (
    <>
      <PageHeader
        title="Feature Flags"
        description="Step 1 of the can() pipeline. A flag resolves on only when its targeting matches — AND across dimensions, OR within one, and a dimension the context cannot answer does not match."
      />

      {canEdit ? null : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.flag.read</span> and not{' '}
          <span className="font-mono">permission.flag.edit</span>, so this page shows the rules and
          offers no controls.
        </output>
      )}

      <Panel
        title="Catalogue"
        description={
          flags.ok
            ? `${flags.data.length} flags. "unset" means no row exists, so the flag resolves from its shipped default — off.`
            : undefined
        }
      >
        {flags.ok ? (
          flags.data.length === 0 ? (
            <EmptyNotice>The flag catalogue is empty.</EmptyNotice>
          ) : (
            <div>
              {flags.data.map((flag) => (
                <FlagRow
                  key={flag.key}
                  flag={flag}
                  /*
                   * `undefined` when `/flags/evaluate` could not be read, which
                   * renders no badge at all — better than a badge claiming
                   * "off for you" on the strength of a failed request.
                   */
                  resolved={resolved.ok ? resolved.data[flag.key] : undefined}
                  canEdit={canEdit}
                  csrfField={<CsrfField />}
                />
              ))}
            </div>
          )
        ) : (
          <ReadNotice reason={flags.reason} />
        )}
      </Panel>

      {/*
       * TASK-092i · feature map §39 "early-access flags" (TASK-092g, PRD §12
       * q822). Explained here, edited where each half lives: the targeting in
       * the rows above, the grant on the plan's entitlement matrix.
       */}
      <Panel
        title="Early access"
        description="How a plan's subscribers see a feature before everybody else."
      >
        <div className="space-y-2 text-sm">
          <p>
            Give a flag the targeting <span className="font-mono">{'{"earlyAccess": true}'}</span>{' '}
            and it matches only signed-in callers whose plan grants the{' '}
            <span className="font-mono">early_access</span> feature key. Like every dimension it is
            AND-ed with the others, and a caller the platform cannot answer for — signed out, or a
            plan that could not be read — does not match. Only{' '}
            <span className="font-mono">true</span> is accepted: &ldquo;everyone without early
            access&rdquo; is not a segment anybody sells.
          </p>
          <p>
            No plan grants <span className="font-mono">early_access</span> until somebody sets that
            cell on its{' '}
            <Link
              className="text-link underline underline-offset-2"
              href="/subscriptions/entitlements"
            >
              entitlement matrix
            </Link>{' '}
            (PRD §12 q822), so a flag targeted this way is on for nobody until then.
          </p>
          <p data-testid="early-access-flags">
            {flags.ok
              ? earlyAccessFlagKeys(flags.data).length === 0
                ? 'No flag is targeted at early access.'
                : `Targeted at early access: ${earlyAccessFlagKeys(flags.data).join(', ')}.`
              : 'The flags could not be read, so which are targeted at early access is unknown.'}
          </p>
        </div>
      </Panel>

      <Panel title="What the public route sees">
        <p className="text-sm text-foreground-muted">
          <span className="font-mono">/flags/evaluate</span> returns resolved booleans and
          structurally nothing else — no state, no rollout percentage and no targeting. Those name
          plan, group and cohort identifiers and describe unreleased features, so a client learns{' '}
          <em>that</em> it may see something and never <em>why</em>. The badges above are that
          endpoint&rsquo;s answer for your own context.
        </p>
      </Panel>
    </>
  );
}
