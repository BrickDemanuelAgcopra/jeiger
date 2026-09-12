/**
 * The prompt registry: rendering, validation, and the write path's three
 * operations.
 *
 * Two rules are asserted here that nothing else would catch:
 *
 * - **A template is `{{var}}` and not Handlebars.** The choice is deliberate —
 *   a prompt is administrator-authored text sent to a model, and a template
 *   language with helpers and partials in it is an execution surface. A missing
 *   variable *throws* rather than rendering empty, because a hole in a prompt
 *   produces a plausible answer to the wrong question.
 * - **A feature key is validated against the catalogue.** The column is `text`,
 *   so `AiPromptInputSchema`'s enum is the only thing standing between an
 *   administrator's typo and a prompt `can()` can never allow.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import {
  MissingPromptVariableError,
  promptVariables,
  renderPromptTemplate,
} from '@jeiger/contracts';

import {
  PromptRejectedError,
  PromptService,
} from '../../../src/modules/ai/prompts/prompt.service.js';
import {
  ADMIN,
  FakeAudit,
  FakeConfigStore,
  FakePromptStore,
  fakeDataSource,
  promptRow,
} from './support/ai-fakes.js';

describe('renderPromptTemplate', () => {
  it('substitutes every occurrence of a variable', () => {
    expect(renderPromptTemplate('{{a}} then {{a}} again', { a: 'x' })).toBe('x then x again');
  });

  it('throws on a variable the caller did not supply', () => {
    expect(() => renderPromptTemplate('Summarise {{text}}', {})).toThrow(
      MissingPromptVariableError,
    );
  });

  it('does not execute anything Handlebars would', () => {
    // `{{#if}}` is not a construct here and not a variable either — the
    // placeholder pattern does not match it, so it survives as literal text.
    // Nothing branches, which is the whole point: what the model is asked is
    // what the stored template says.
    expect(renderPromptTemplate('{{#if admin}}x{{/if}}', {})).toBe('{{#if admin}}x{{/if}}');
  });

  it('lists the variables a template needs, for the console to build a form', () => {
    expect(promptVariables('Hello {{name}}, about {{topic}} and {{name}}')).toEqual([
      'name',
      'topic',
    ]);
  });
});

describe('PromptService', () => {
  let store: FakePromptStore;
  let audit: FakeAudit;
  let service: PromptService;

  const validInput = {
    capability: 'chat' as const,
    template: 'Summarise: {{text}}',
    featureKey: 'ai.assistant',
  };

  beforeEach(() => {
    store = new FakePromptStore([promptRow()]);
    audit = new FakeAudit();
    service = new PromptService(
      store as never,
      fakeDataSource(),
      audit as never,
      new FakeConfigStore() as never,
    );
  });

  describe('createVersion', () => {
    it('refuses a key that is not dotted lower_snake_case', async () => {
      await expect(service.createVersion('Not A Key', validInput, ADMIN)).rejects.toMatchObject({
        reason: 'bad_key',
      });
    });

    it('refuses a feature key that is not catalogued', async () => {
      // `AiPromptInputSchema.featureKey` is the catalogue's own enum, so the
      // refusal comes from the schema and arrives as `invalid` with the
      // offending field named. Either way the prompt is never written: a key
      // `can()` cannot resolve would be a prompt nothing could ever allow.
      try {
        await service.createVersion(
          'test.new',
          { ...validInput, featureKey: 'ai.doesnotexist' },
          ADMIN,
        );
        expect.unreachable('the service should have refused');
      } catch (error) {
        expect(error).toBeInstanceOf(PromptRejectedError);
        expect((error as PromptRejectedError).issues.map((issue) => issue.path)).toContain(
          'featureKey',
        );
      }
    });

    it('refuses an input the schema rejects, and says which field', async () => {
      try {
        await service.createVersion('test.new', { ...validInput, capability: 'telepathy' }, ADMIN);
        expect.unreachable('the service should have refused');
      } catch (error) {
        expect(error).toBeInstanceOf(PromptRejectedError);
        expect((error as PromptRejectedError).reason).toBe('invalid');
        expect((error as PromptRejectedError).issues.length).toBeGreaterThan(0);
      }
    });
  });

  describe('the console metadata', () => {
    it('reports the variables and a token estimate beside each prompt', async () => {
      const [entry] = await service.active();

      expect(entry?.variables).toEqual(['text']);
      expect(entry?.estimatedTokens).toBeGreaterThan(0);
    });

    it('has no update and no delete', () => {
      // The immutability rule, asserted as an absence: a version is never
      // rewritten, so there is no method that could.
      const surface = Object.getOwnPropertyNames(PromptService.prototype);

      expect(surface).not.toContain('update');
      expect(surface).not.toContain('delete');
      expect(surface).toContain('createVersion');
      expect(surface).toContain('activate');
      expect(surface).toContain('deactivate');
    });
  });

  describe('preview', () => {
    it('renders through the same scrubber the run path uses', async () => {
      store.rows = [
        promptRow({
          template: 'Summarise: {{text}}',
          guardrailsJson: { scrubPii: ['email'], denyInput: [], denyOutput: [] },
        }),
      ];

      const preview = await service.preview('test.summarise', { text: 'alice@example.com' });

      expect(preview.text).not.toContain('alice@example.com');
      expect(preview.redactions.email).toBe(1);
      expect(preview.withinLimit).toBe(true);
    });

    it('reports a long prompt rather than throwing on it', async () => {
      // An administrator asking "how long is this" is entitled to the number.
      store.rows = [promptRow({ template: 'x'.repeat(400_000), tokenLimit: 10 })];

      const preview = await service.preview('test.summarise', {});

      expect(preview.withinLimit).toBe(false);
      expect(preview.maxInputTokens).toBe(10);
    });

    it('refuses a missing variable, naming it', async () => {
      await expect(service.preview('test.summarise', {})).rejects.toMatchObject({
        reason: 'missing_variable',
      });
    });

    it('404s a key with no active version', async () => {
      store.rows = [];

      await expect(service.preview('test.summarise', { text: 'x' })).rejects.toMatchObject({
        reason: 'not_found',
      });
    });
  });
});
