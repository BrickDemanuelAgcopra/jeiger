/**
 * AI ▸ Models/Prompts (`AI-1`, feature map §33, §40 · P84d · TASK-084d).
 *
 * TASK-084's own line says "prompts editable in admin", P27 built
 * `/admin/ai/prompts/*` to do it, and until now **nothing called it**. This is
 * that caller, and it is the screen the rest of P84 depends on: every one of the
 * seven AI features ships with its prompt key named and unregistered (q586,
 * q592, q593), so nothing any of them touches answers anything until somebody
 * writes a prompt here.
 *
 * ## Three verbs, because a version is immutable
 *
 * Write a version, turn one on, turn a key off. There is no edit and no delete:
 * an edit is a new version and "stop using this" leaves every version standing,
 * which is what makes `ai_prompts` answerable after the fact. Writing does not
 * activate — see `actions/ai.actions.ts` for why the two clicks are worth it.
 *
 * ## The kill switch is a config row and is edited below
 *
 * `/admin/ai` offers no toggle of its own, deliberately: `ai.enabled` goes
 * through the one audited config editor like every other rule, so there is one
 * write path and one audit trail rather than a second one that happens to be
 * called a kill switch.
 */

import type { Metadata } from 'next';
import type { Route } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Badge, Button, Input } from '@jeiger/ui';
import { AiPromptKeySchema, FEATURE_KEYS } from '@jeiger/contracts';

import { AiConsoleRules, CapabilityPanel, money } from '@/components/ai/ai-panels';
import { PromptVersionForm } from '@/components/ai/prompt-forms';
import { CsrfField } from '@/components/csrf-field';
import { Key } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice, TableScroll } from '@/components/panel';
import { DataTable, Dash } from '@/components/table';
import { PROMPT_OUTCOMES } from '@/lib/ai-consoles';
import { can } from '@/lib/operator';
import { aiModels, aiStatus, listPrompts } from '@/lib/server/ai';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Models/Prompts' };

const PATH = '/ai/models-prompts';

export default async function AiModelsPromptsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const pick = (name: string): string | undefined =>
    typeof params[name] === 'string' ? params[name] : undefined;

  /*
   * The "find a key" form is a GET and cannot write a path segment, so it
   * arrives here as `?key=` and is sent on. Validated against the same pattern
   * the API accepts, so a hand-typed `../` is a page that narrows to nothing
   * rather than a request that gets refused with a stack trace.
   */
  const wanted = pick('key');
  if (wanted !== undefined) {
    const parsed = AiPromptKeySchema.safeParse(wanted);
    if (parsed.success) redirect(`${PATH}/${encodeURIComponent(parsed.data)}` as Route);
  }

  const [session, status, models, prompts, settings, flags] = await Promise.all([
    currentSession(),
    aiStatus(),
    aiModels(),
    listPrompts(),
    listConfig(),
    listFlags(),
  ]);

  const canManage = can(session, 'permission.ai.manage');
  /*
   * What a decision did, read back off the URL against a **closed list**. The
   * control that made it unmounts with the row's state — turning a key off
   * removes the button that did it — so this is the only place the outcome can
   * be said (P52's rule, P83d's second sighting).
   */
  const decidedParam = pick('decided');
  const decided = PROMPT_OUTCOMES.find((outcome) => outcome === decidedParam);

  return (
    <>
      <PageHeader
        title="Models/Prompts"
        description="Every prompt the platform runs, and the provider and model settings behind them. A version is immutable: an edit is a new version, and turning a key off leaves its history standing."
      />

      {decided === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {decided === 'activated'
            ? 'Turned on. Callers of this key reach the model from the next request.'
            : decided === 'deactivated'
              ? 'Turned off. Every version stands; the feature that reads this key now answers as though no prompt were written.'
              : 'Saved.'}
        </output>
      )}

      <CapabilityPanel status={status} />

      <Panel
        title="Active prompts"
        description="GET /admin/ai/prompts. One row per key — the version currently in use."
      >
        {prompts.ok ? (
          prompts.data.length === 0 ? (
            <EmptyNotice>
              No prompt has been written on this deployment. That is the shipped state, not a fault:
              a prompt is copy and copy is an administrator&rsquo;s decision, so every AI feature
              names its key and waits. Until one is written here, each of them answers as though the
              model were switched off.
            </EmptyNotice>
          ) : (
            <TableScroll>
              <DataTable
                caption="Active prompts: key, capability, gate and limits"
                columns={[
                  { key: 'key', header: 'Key', mono: true },
                  { key: 'version', header: 'Version', numeric: true },
                  { key: 'capability', header: 'Capability', mono: true },
                  { key: 'gate', header: 'Gate' },
                  { key: 'limits', header: 'Limits', mono: true },
                  { key: 'vars', header: 'Variables', mono: true },
                ]}
                empty="No active prompts."
                rows={prompts.data.map((prompt) => ({
                  key: prompt.id,
                  cells: {
                    key: (
                      <Link
                        href={`${PATH}/${encodeURIComponent(prompt.key)}` as Route}
                        className="underline underline-offset-4"
                      >
                        {prompt.key}
                      </Link>
                    ),
                    version: prompt.version,
                    capability: prompt.capability,
                    gate:
                      prompt.featureKey === null || prompt.featureKey === undefined ? (
                        <Badge mono size="sm" tone="warning">
                          no feature key
                        </Badge>
                      ) : (
                        <Badge mono size="sm">
                          {prompt.featureKey}
                        </Badge>
                      ),
                    limits: `${prompt.dailyLimit ?? '∞'}/day · ${
                      prompt.tokenLimit ?? 'default'
                    } tokens`,
                    vars: prompt.variables.length === 0 ? <Dash /> : prompt.variables.join(', '),
                  },
                }))}
              />
            </TableScroll>
          )
        ) : (
          <ReadNotice reason={prompts.reason} />
        )}

        <p className="pt-3 text-xs text-foreground-muted">
          A row reading <strong>no feature key</strong> is not necessarily wrong — a prompt a
          background job runs must have none, because a job has no account and a key would refuse
          every call at <span className="font-mono">can()</span>&rsquo;s{' '}
          <span className="font-mono">plan</span> step. It <em>is</em> worth checking against who
          triggers it: an ungated prompt a person can reach is bounded only by its daily limit,
          counted against one shared bucket (PRD §12 q592).
        </p>
      </Panel>

      <Panel
        title="Model prices"
        description="GET /admin/ai/models. Micro-units per million tokens, from ai.model_pricing."
      >
        {models.ok ? (
          models.data.pricing.length === 0 ? (
            <EmptyNotice>
              <Key>ai.model_pricing</Key> is unset, which is a purchasing decision and so the key
              ships with no default. An unpriced model records <strong>zero cost</strong> rather
              than a guess, so until this is filled in the figures on AI ▸ Usage/Cost count tokens
              honestly and money as nothing.
            </EmptyNotice>
          ) : (
            <TableScroll>
              <DataTable
                caption="Model prices per million tokens"
                columns={[
                  { key: 'model', header: 'Model', mono: true },
                  { key: 'input', header: 'Input / 1M', numeric: true },
                  { key: 'output', header: 'Output / 1M', numeric: true },
                ]}
                empty="No prices."
                rows={models.data.pricing.map((price) => ({
                  key: price.model,
                  cells: {
                    model: price.model,
                    input: money(price.inputPerMillion, price.currency),
                    output: money(price.outputPerMillion, price.currency),
                  },
                }))}
              />
            </TableScroll>
          )
        ) : (
          <ReadNotice reason={models.reason} />
        )}
      </Panel>

      <Panel
        title="Write a version"
        description="POST /admin/ai/prompts/:key/versions. It is saved inactive; turn it on from the key's own page."
      >
        {canManage ? (
          <PromptVersionForm csrfField={<CsrfField />} featureKeys={[...FEATURE_KEYS]} />
        ) : (
          <output className="block text-sm text-foreground-muted">
            Writing a prompt needs <Key>permission.ai.manage</Key>, which you do not hold. The table
            above is the same one the operator who writes them sees.
          </output>
        )}
      </Panel>

      <Panel
        title="Find a key"
        description="Go straight to a key's history, whether or not it is active."
      >
        {/*
         * A GET form cannot produce a path segment, so it lands back here with
         * `?key=` and the branch above sends it on. A `'use client'` component
         * doing the navigation would be a router push for a plain link.
         */}
        <form className="flex flex-wrap items-end gap-2" action={PATH}>
          <Input name="key" label="Prompt key" mono placeholder="business.digest" />
          <Button type="submit" size="sm" variant="secondary">
            Open
          </Button>
        </form>
        <p className="pt-2 text-xs text-foreground-muted">
          A key with no version answers 404 — which, on a fresh deployment, is every key every
          feature names.
        </p>
      </Panel>

      <AiConsoleRules
        console="models-prompts"
        settings={settings}
        flags={flags}
        canEdit={can(session, 'permission.config.edit')}
      />
    </>
  );
}
