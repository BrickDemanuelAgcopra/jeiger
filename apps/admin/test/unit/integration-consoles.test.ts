/**
 * Integrations — the table seven §40 children are drawn from, and the one rule
 * each provider form is drawn by (P91d · TASK-091d; ADR-120).
 *
 * What is worth asserting without a server:
 *
 * 1. **every catalogued provider has exactly one home** — a child's kinds or
 *    the section page's `OTHER_KINDS` — so a kind added to the catalogue
 *    tomorrow is drawn somewhere, and never twice;
 * 2. **the table is the nav**, in both directions, and every row has a route
 *    file that draws that row;
 * 3. **a control is drawn only where `IntegrationAdminService` would accept
 *    it** — swept over the shipped catalogue, restating the service's three
 *    refusals rather than trusting a list;
 * 4. **the form sends only what it drew**, with a blank number as `null`;
 * 5. **a primary's home really edits it**, by reading the page named.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import {
  AI_FAILOVER_CAPABILITIES,
  INTEGRATION_KINDS,
  INTEGRATION_PROVIDERS,
  PERMISSIONS,
  PROVIDER_CAPABILITIES,
  isFailoverKind,
  type AiProviderName,
  type IntegrationKind,
} from '@jeiger/contracts';

import {
  INTEGRATION_OUTCOMES,
  KIND_LABEL,
  OTHER_KINDS,
  OTHER_PRIMARIES,
  PROVIDER_CONSOLES,
  PROVIDER_CONSOLE_SLUGS,
  integrationOutcomeOf,
  providerControls,
  readProviderForm,
  secretSentence,
} from '../../src/lib/integration-consoles';
import { navNodeAt, navSectionOf } from '../../src/lib/nav';

const APP_DIR = resolve(import.meta.dirname, '../../src/app/(admin)');

function pageSource(path: string): string {
  return readFileSync(resolve(APP_DIR, `.${path}`, 'page.tsx'), 'utf8');
}

const providerOf = (key: string) => {
  const found = INTEGRATION_PROVIDERS.find((entry) => entry.key === key);
  if (found === undefined) throw new Error(`${key} is not catalogued`);
  return found;
};

describe('the Integrations section', () => {
  it('is built by this task and asks the read permission its routes ask', () => {
    const section = navSectionOf('/integrations');
    expect(section?.built).toBe(true);
    expect(section?.task).toBe('TASK-091d');
    expect(section?.permission).toBe('permission.api.read');
    const read = PERMISSIONS.find((entry) => entry.key === 'permission.api.read');
    // Non-mutating, so the Read-only Auditor holds it by derivation (P55).
    expect(read?.mutating).toBe(false);
  });

  it('has one provider console per nav child that is a filter of the providers list', () => {
    const children = navSectionOf('/integrations')?.children.map((child) => child.slug) ?? [];
    const others = children.filter(
      (slug) => !(PROVIDER_CONSOLE_SLUGS as readonly string[]).includes(slug),
    );
    // The two children that are not a providers list, and nothing else.
    expect(others.toSorted()).toEqual(['apis-keys-oauth', 'webhooks']);
    for (const slug of PROVIDER_CONSOLE_SLUGS) {
      expect(children, `${slug} is not a §40 child`).toContain(slug);
      expect(navNodeAt(`/integrations/${slug}`)?.label).toBe(PROVIDER_CONSOLES[slug].label);
    }
  });

  it.each(PROVIDER_CONSOLE_SLUGS)(
    '/integrations/%s has a route file that draws its row',
    (slug) => {
      const path = `/integrations/${slug}`;
      expect(existsSync(resolve(APP_DIR, `.${path}`, 'page.tsx'))).toBe(true);
      expect(pageSource(path)).toContain(`<ProviderConsolePage slug="${slug}"`);
    },
  );
});

describe('where each provider is edited', () => {
  it('gives every kind exactly one home: a child, or the section page', () => {
    for (const kind of INTEGRATION_KINDS) {
      const homes = [
        ...PROVIDER_CONSOLE_SLUGS.filter((slug) =>
          (PROVIDER_CONSOLES[slug].kinds as readonly IntegrationKind[]).includes(kind),
        ),
        ...(OTHER_KINDS.includes(kind) ? ['/integrations'] : []),
      ];
      expect(homes, `${kind} is drawn on ${homes.length} pages`).toHaveLength(1);
    }
  });

  it('therefore draws every catalogued provider on exactly one page', () => {
    for (const provider of INTEGRATION_PROVIDERS) {
      const pages = [
        ...PROVIDER_CONSOLE_SLUGS.filter((slug) =>
          (PROVIDER_CONSOLES[slug].kinds as readonly IntegrationKind[]).includes(provider.kind),
        ),
        ...(OTHER_KINDS.includes(provider.kind) ? ['/integrations'] : []),
      ];
      expect(pages, provider.key).toHaveLength(1);
    }
  });

  it('labels every kind', () => {
    expect(Object.keys(KIND_LABEL).toSorted()).toEqual([...INTEGRATION_KINDS].toSorted());
  });

  it('says POS/CRM has no vendor, and names the question, because nothing is catalogued', () => {
    expect(
      INTEGRATION_PROVIDERS.some((entry) => entry.kind === 'pos' || entry.kind === 'crm'),
    ).toBe(false);
    expect(PROVIDER_CONSOLES['pos-crm'].question).toBe('PRD §12 q766');
    // Every other child has a vendor to show, so none of them carries a question.
    for (const slug of PROVIDER_CONSOLE_SLUGS.filter((entry) => entry !== 'pos-crm')) {
      expect('question' in PROVIDER_CONSOLES[slug], slug).toBe(false);
    }
  });
});

describe('a primary is explained where it is chosen, and edited on its own page', () => {
  /*
   * The page named must really edit the key — by its prefix or its exact name
   * — or the "edited at" link sends an operator to a page with no editor for
   * it. The ELSEWHERE rule from P85e.
   */
  const primaries = [
    ...PROVIDER_CONSOLE_SLUGS.flatMap((slug) =>
      PROVIDER_CONSOLES[slug].primaries.map((primary) => ({ ...primary, slug })),
    ),
    ...OTHER_PRIMARIES.map((primary) => ({ ...primary, slug: '' })),
  ];

  it.each(primaries)('$key', (primary) => {
    if (primary.editedAt === null) {
      // Edited on the child itself: it must be one of the child's own keys.
      const entry = PROVIDER_CONSOLES[primary.slug as keyof typeof PROVIDER_CONSOLES];
      expect(entry.keys as readonly string[]).toContain(primary.key);
      return;
    }
    const source =
      primary.editedAt === '/ai/models-prompts'
        ? readFileSync(resolve(import.meta.dirname, '../../src/lib/ai-consoles.ts'), 'utf8')
        : pageSource(primary.editedAt);
    const prefix = `${primary.key.split('.')[0] ?? ''}.`;
    expect(
      source.includes(`'${primary.key}'`) || source.includes(`'${prefix}'`),
      `${primary.editedAt} does not edit ${primary.key}`,
    ).toBe(true);
  });
});

describe('providerControls — drawn only where the service accepts', () => {
  it.each(INTEGRATION_PROVIDERS.map((entry) => [entry.key, entry] as const))(
    '%s',
    (_key, provider) => {
      const controls = providerControls(provider);
      // `failover_unsupported`: a priority only on a kind that reads an order.
      expect(controls.priority).toBe(isFailoverKind(provider.kind));
      // `secret_is_environment` / `no_secret`: a credential only when sealed on the row.
      expect(controls.credential).toBe(provider.secretSource === 'vault');
      // `not_ai`, `unsupported`, never `embed`.
      if (provider.kind !== 'ai') {
        expect(controls.models).toEqual([]);
      } else {
        const offered = PROVIDER_CAPABILITIES[provider.name as AiProviderName];
        expect(controls.models.length).toBeGreaterThan(0);
        for (const capability of controls.models) {
          expect(offered).toContain(capability);
          expect(AI_FAILOVER_CAPABILITIES).toContain(capability);
        }
        expect(controls.models as readonly string[]).not.toContain('embed');
      }
    },
  );
});

describe('readProviderForm', () => {
  function formOf(entries: Record<string, string>): FormData {
    const form = new FormData();
    for (const [name, value] of Object.entries(entries)) form.set(name, value);
    return form;
  }

  it('sends a blank priority and ceiling as null, never zero', () => {
    const read = readProviderForm(
      formOf({ enabled: 'on', priority: '', rateLimitPerMinute: ' ' }),
      providerOf('email.brevo'),
    );
    expect(read).toEqual({
      ok: true,
      body: { enabled: true, rateLimitPerMinute: null, priority: null },
    });
  });

  it('sends enabled: false when the box is unticked, because an unticked box sends nothing', () => {
    const read = readProviderForm(formOf({ rateLimitPerMinute: '600' }), providerOf('gif.giphy'));
    expect(read).toEqual({ ok: true, body: { enabled: false, rateLimitPerMinute: 600 } });
  });

  it('never sends a priority for a kind that does not fail over, whatever the form carries', () => {
    const read = readProviderForm(
      formOf({ enabled: 'on', priority: '3' }),
      providerOf('captcha.turnstile'),
    );
    expect(read.ok && 'priority' in read.body).toBe(false);
  });

  it('sends settings only for AI, with blank models dropped and embed ignored', () => {
    const ai = readProviderForm(
      formOf({
        enabled: 'on',
        priority: '2',
        'models.chat': ' claude-sonnet-5 ',
        'models.vision': '',
        'models.embed': 'something',
      }),
      providerOf('ai.anthropic'),
    );
    expect(ai).toEqual({
      ok: true,
      body: {
        enabled: true,
        rateLimitPerMinute: null,
        priority: 2,
        settings: { models: { chat: 'claude-sonnet-5' } },
      },
    });

    const email = readProviderForm(
      formOf({ enabled: 'on', 'models.chat': 'x' }),
      providerOf('email.sendgrid'),
    );
    expect(email.ok && 'settings' in email.body).toBe(false);
  });

  it.each(['0', '1001', '1e3', '2.5', '-1', 'ten'])(
    'refuses a priority of %j at the API’s own path',
    (value) => {
      const read = readProviderForm(formOf({ priority: value }), providerOf('geocoder.mapbox'));
      expect(read.ok).toBe(false);
      expect(read.ok ? [] : read.fieldErrors.map((error) => error.path)).toEqual(['priority']);
    },
  );
});

describe('secretSentence', () => {
  it('names the variables for a deployment secret and never a value', () => {
    const sendgrid = providerOf('email.sendgrid');
    const sentence = secretSentence({ ...sendgrid, configured: false, hasCredential: false });
    for (const name of sendgrid.secretEnv) expect(sentence).toContain(name);
    expect(sentence).toContain('not deployed');
  });

  it('says a vault provider without a credential cannot be used', () => {
    const vault = INTEGRATION_PROVIDERS.find((entry) => entry.secretSource === 'vault');
    expect(vault).toBeDefined();
    if (vault === undefined) return;
    expect(secretSentence({ ...vault, configured: false, hasCredential: false })).toMatch(
      /cannot be used/u,
    );
  });
});

describe('outcomes', () => {
  it('reads only a closed list', () => {
    for (const key of Object.keys(INTEGRATION_OUTCOMES)) {
      expect(integrationOutcomeOf(key)).toBe(key);
    }
    expect(integrationOutcomeOf('toString')).toBeUndefined();
    expect(integrationOutcomeOf('<script>')).toBeUndefined();
    expect(integrationOutcomeOf(['saved'])).toBeUndefined();
  });
});
