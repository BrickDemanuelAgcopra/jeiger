/**
 * One prompt key: every version of it, and the three decisions
 * (`AI-1`, feature map §33 · P84d).
 *
 * `GET /admin/ai/prompts/:key/history` answers newest first and **404s a key
 * with no version** — which, on a fresh deployment, is every key every feature
 * names. So the not-found state here is not an error page: it says the key is
 * unwritten and offers the form that writes it, because that is what an
 * operator who followed a link from a feature screen came to do.
 *
 * ## The preview is the middle step, and it is the point of not auto-activating
 *
 * `POST /:key/preview` renders the **active** version with values, after PII
 * scrubbing, and says how many of each kind the scrubber removed — never what.
 * That is the same discipline `ai_usage_daily` keeps: this console is allowed to
 * know a prompt is expensive and is never allowed to know what anybody wrote.
 */

import type { Metadata } from 'next';
import { Badge } from '@jeiger/ui';
import { FEATURE_KEYS } from '@jeiger/contracts';

import {
  ActivateForm,
  DeactivateForm,
  PreviewForm,
  PromptVersionForm,
} from '@/components/ai/prompt-forms';
import { CsrfField } from '@/components/csrf-field';
import { Facts, Key, json } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PROMPT_OUTCOMES } from '@/lib/ai-consoles';
import { can } from '@/lib/operator';
import { promptHistory } from '@/lib/server/ai';
import { currentSession } from '@/lib/server/roles';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ readonly key: string }>;
}): Promise<Metadata> {
  return { title: (await params).key };
}

export default async function PromptKeyPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly key: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const promptKey = decodeURIComponent((await params).key);
  const query = await searchParams;
  const decidedParam = typeof query['decided'] === 'string' ? query['decided'] : undefined;
  const decided = PROMPT_OUTCOMES.find((outcome) => outcome === decidedParam);

  const [session, history] = await Promise.all([currentSession(), promptHistory(promptKey)]);
  const canManage = can(session, 'permission.ai.manage');
  const active = history.ok ? history.data.find((row) => row.active) : undefined;

  return (
    <>
      <PageHeader
        title={promptKey}
        description="Every version ever written under this key, newest first. A version is immutable: an edit is a new version, and turning the key off leaves all of them standing."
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

      <Panel
        title="Versions"
        description="GET /admin/ai/prompts/:key/history."
        actions={
          active === undefined || !canManage ? undefined : (
            <DeactivateForm promptKey={promptKey} csrfField={<CsrfField />} />
          )
        }
      >
        {history.ok ? (
          history.data.length === 0 ? (
            <EmptyNotice>No versions.</EmptyNotice>
          ) : (
            <div className="space-y-4">
              {history.data.map((version) => (
                <section
                  key={version.id}
                  className="space-y-2 rounded-card border border-border p-3"
                  aria-labelledby={`version-${version.id}`}
                >
                  <h3
                    id={`version-${version.id}`}
                    className="flex items-center gap-2 text-sm font-medium"
                  >
                    <span>Version {version.version}</span>
                    {version.active ? (
                      <Badge mono size="sm" tone="success">
                        active
                      </Badge>
                    ) : canManage ? (
                      <ActivateForm
                        id={version.id}
                        promptKey={promptKey}
                        csrfField={<CsrfField />}
                      />
                    ) : null}
                  </h3>
                  <Facts
                    items={[
                      ['Capability', version.capability],
                      ['Model', version.model ?? 'follows ai.models'],
                      [
                        'Feature key',
                        version.featureKey ?? 'none — nobody may trigger this prompt by hand',
                      ],
                      [
                        'Daily limit',
                        version.dailyLimit === null || version.dailyLimit === undefined
                          ? 'only can() bounds it'
                          : String(version.dailyLimit),
                      ],
                      [
                        'Input ceiling',
                        version.tokenLimit === null || version.tokenLimit === undefined
                          ? 'ai.max_input_tokens'
                          : String(version.tokenLimit),
                      ],
                      ['Estimated tokens', version.estimatedTokens.toLocaleString('en')],
                      [
                        'Variables',
                        version.variables.length === 0 ? 'none' : version.variables.join(', '),
                      ],
                      ['Written by', version.updatedBy ?? 'seed'],
                      ['Written at', version.createdAt],
                      ['Description', version.description ?? '—'],
                      ['params', json(version.params)],
                      ['guardrails', json(version.guardrails)],
                    ]}
                  />
                  <pre className="max-h-64 overflow-auto rounded-card border border-border bg-surface-muted p-2 font-mono text-xs whitespace-pre-wrap">
                    {version.template}
                  </pre>
                </section>
              ))}
            </div>
          )
        ) : history.reason === 'not_found' ? (
          <EmptyNotice>
            Nothing has ever been written under <Key>{promptKey}</Key>. That is the shipped state
            for every key a P84 feature names — a prompt is copy and copy is an
            administrator&rsquo;s decision. Write the first version below and the feature that reads
            this key starts answering.
          </EmptyNotice>
        ) : (
          <ReadNotice reason={history.reason} />
        )}
      </Panel>

      {active === undefined || !canManage ? null : (
        <Panel
          title="Preview"
          description="POST /admin/ai/prompts/:key/preview — the active version, rendered with values, after PII scrubbing."
        >
          <PreviewForm
            promptKey={promptKey}
            variables={active.variables}
            csrfField={<CsrfField />}
          />
        </Panel>
      )}

      <Panel
        title="Write the next version"
        description="Saved inactive. Read it back and preview it before turning it on."
      >
        {canManage ? (
          <PromptVersionForm
            csrfField={<CsrfField />}
            defaultKey={promptKey}
            featureKeys={[...FEATURE_KEYS]}
          />
        ) : (
          <output className="block text-sm text-foreground-muted">
            Writing a prompt needs <Key>permission.ai.manage</Key>, which you do not hold.
          </output>
        )}
      </Panel>
    </>
  );
}
