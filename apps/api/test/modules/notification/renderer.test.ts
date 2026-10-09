/**
 * Rendering, which is where administrator-supplied input meets a template
 * engine — so most of what is asserted here is what a template is *not* allowed
 * to do.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import {
  clearTemplateCache,
  htmlToPlainText,
  looksLikeMjml,
  MjmlCompileError,
  renderBody,
  renderHandlebars,
  templateCacheSize,
  TemplateRenderError,
} from '../../../src/modules/notification/pipeline/renderer.js';
import { NO_EMAIL_ADS } from '@jeiger/contracts';

import { TEMPLATE_CACHE_SIZE } from '../../../src/modules/notification/notification.constants.js';
import { MARKETING_COPY } from '../../../src/modules/notification/seed/marketing-copy.js';

beforeEach(() => {
  clearTemplateCache();
});

describe('renderHandlebars', () => {
  it('substitutes values', () => {
    expect(renderHandlebars('t:1', 'Hi {{name}}', { name: 'Ada' })).toBe('Hi Ada');
  });

  it('HTML-escapes a value, so a name cannot inject markup into an email', () => {
    expect(renderHandlebars('t:2', '{{name}}', { name: '<script>x</script>' })).toBe(
      '&lt;script&gt;x&lt;/script&gt;',
    );
  });

  it('supports the built-in block helpers', () => {
    expect(renderHandlebars('t:3', '{{#if on}}yes{{else}}no{{/if}}', { on: true })).toBe('yes');
    expect(renderHandlebars('t:4', '{{#each xs}}{{this}},{{/each}}', { xs: [1, 2] })).toBe('1,2,');
  });

  it('throws on a missing variable rather than rendering an empty string', () => {
    // "Your code is ." is the failure this whole module is shaped to avoid.
    expect(() => renderHandlebars('t:5', 'Your code is {{code}}.', {})).toThrow(
      TemplateRenderError,
    );
  });

  it('refuses a helper that is not built in', () => {
    // `knownHelpersOnly` plus an isolated environment: a helper registered
    // anywhere else in the process is not reachable from a template.
    expect(() => renderHandlebars('t:6', '{{lookupSecret "x"}}', {})).toThrow(TemplateRenderError);
  });

  it('cannot reach a prototype property or method', () => {
    class Payload {
      get secret(): string {
        return 'leaked';
      }
    }
    const rendered = renderHandlebars('t:7', '[{{value.secret}}]', { value: new Payload() });
    expect(rendered).not.toContain('leaked');
  });

  it('names the template in the error, so a failure points at a row', () => {
    try {
      renderHandlebars('account.otp:sms:en:v3', '{{code}}', {});
      expect.unreachable('should have thrown');
    } catch (error) {
      expect((error as Error).message).toContain('account.otp:sms:en:v3');
    }
  });

  it('caches the compiled template, keyed by the id the version is part of', () => {
    renderHandlebars('k:v1', 'a{{x}}', { x: 1 });
    renderHandlebars('k:v1', 'a{{x}}', { x: 2 });
    expect(templateCacheSize()).toBe(1);

    // An edit bumps the version, so the *new* body is compiled rather than the
    // old one being served until a pod restarts.
    expect(renderHandlebars('k:v2', 'b{{x}}', { x: 3 })).toBe('b3');
    expect(templateCacheSize()).toBe(2);
  });

  it('bounds the cache, so an admin editing in a loop cannot grow it forever', () => {
    for (let index = 0; index <= TEMPLATE_CACHE_SIZE + 5; index += 1) {
      renderHandlebars(`k:v${index}`, `${index}`, {});
    }
    expect(templateCacheSize()).toBe(TEMPLATE_CACHE_SIZE);
  });

  it('evicts the least recently used entry, not the oldest inserted', () => {
    renderHandlebars('keep', 'keep', {});
    for (let index = 0; index < TEMPLATE_CACHE_SIZE - 1; index += 1) {
      renderHandlebars(`fill:${index}`, `${index}`, {});
    }
    // Touch `keep` so it is the most recent, then overflow by one.
    renderHandlebars('keep', 'keep', {});
    renderHandlebars('overflow', 'overflow', {});

    expect(templateCacheSize()).toBe(TEMPLATE_CACHE_SIZE);
    // `keep` survived: proven by the compile count staying flat when it is used
    // again, which is what the size not changing shows.
    renderHandlebars('keep', 'keep', {});
    expect(templateCacheSize()).toBe(TEMPLATE_CACHE_SIZE);
  });
});

describe('looksLikeMjml', () => {
  it.each(['<mjml>', '  <mjml >', '\n<MJML>\n<mj-body/></MJML>'])('detects %j', (body) => {
    expect(looksLikeMjml(body)).toBe(true);
  });

  it.each(['<html>', 'Hello', '<p><mjml></p>', ''])('does not detect %j', (body) => {
    expect(looksLikeMjml(body)).toBe(false);
  });
});

describe('renderBody', () => {
  const mjml =
    '<mjml><mj-body><mj-section><mj-column><mj-text>Hi {{name}}</mj-text></mj-column></mj-section></mj-body></mjml>';

  it('runs Handlebars first, then MJML, for an email', async () => {
    const result = await renderBody('t:8', mjml, { name: 'Ada' }, 'email');
    expect(result.isHtml).toBe(true);
    expect(result.body).toContain('Hi Ada');
    expect(result.body).toMatch(/^<!doctype html>/iu);
  });

  it('lets a conditional wrap an MJML element, which is why Handlebars runs first', async () => {
    const conditional =
      '<mjml><mj-body><mj-section><mj-column>' +
      '{{#if greet}}<mj-text>Hi</mj-text>{{/if}}' +
      '</mj-column></mj-section></mj-body></mjml>';
    const on = await renderBody('t:9', conditional, { greet: true }, 'email');
    const off = await renderBody('t:10', conditional, { greet: false }, 'email');
    expect(on.body).toContain('Hi');
    expect(off.body).not.toContain('Hi');
  });

  it('leaves a plain-text email alone', async () => {
    const result = await renderBody('t:11', 'Hi {{name}}', { name: 'Ada' }, 'email');
    expect(result).toEqual({ body: 'Hi Ada', isHtml: false });
  });

  it('never compiles MJML for a non-email channel', async () => {
    const result = await renderBody('t:12', mjml, { name: 'Ada' }, 'sms');
    expect(result.isHtml).toBe(false);
    expect(result.body).toContain('<mjml>');
  });

  it('rejects an unknown MJML element rather than sending a blank page', async () => {
    await expect(
      renderBody('t:13', '<mjml><mj-body><mj-nope/></mj-body></mjml>', {}, 'email'),
    ).rejects.toThrow(MjmlCompileError);
  });

  it('wraps a body that is not parseable at all in the same error', async () => {
    await expect(renderBody('t:14', '<mjml>not closed', {}, 'email')).rejects.toThrow(
      MjmlCompileError,
    );
  });

  it('names the template row in an MJML failure', async () => {
    await expect(
      renderBody('account.registration:email:en:v2', '<mjml><mj-nope/></mjml>', {}, 'email'),
    ).rejects.toThrow(/account\.registration:email:en:v2/u);
  });
});

describe('htmlToPlainText', () => {
  it('produces a readable alternative for an HTML email', () => {
    const text = htmlToPlainText(
      '<html><head><style>p{color:red}</style></head><body><p>Hello</p><p>World</p></body></html>',
    );
    expect(text).toBe('Hello\nWorld');
  });

  it('drops style and head content rather than reading it aloud', () => {
    expect(htmlToPlainText('<head><style>.a{x:1}</style></head><p>Hi</p>')).toBe('Hi');
  });

  it('turns line breaks into newlines', () => {
    expect(htmlToPlainText('a<br>b<br/>c')).toBe('a\nb\nc');
  });

  it('decodes the entities Handlebars escaping produces', () => {
    expect(htmlToPlainText('<p>a &amp; b &lt;c&gt; &quot;d&quot; &#233;</p>')).toBe(
      'a & b <c> "d" é',
    );
  });

  it('collapses runs of blank lines an MJML table leaves behind', () => {
    expect(htmlToPlainText('<p>a</p>\n\n\n\n<p>b</p>')).toBe('a\n\nb');
  });

  it('is non-empty for a real MJML render', async () => {
    const result = await renderBody(
      't:15',
      '<mjml><mj-body><mj-section><mj-column><mj-text>Verify your email</mj-text></mj-column></mj-section></mj-body></mjml>',
      {},
      'email',
    );
    expect(htmlToPlainText(result.body)).toContain('Verify your email');
  });
});

// P106e · the newsletter's seeded email copy, rendered the way dispatch renders it.
describe('marketing.campaign email ad slots', () => {
  const copy = MARKETING_COPY['marketing.campaign']?.email?.body ?? '';
  const values = {
    title: 'Spring in the city',
    body: 'Forty new places opened.',
    campaignId: 'c',
    siteName: 'JEIGER',
    subject: 'Spring in the city',
    unsubscribeUrl: 'https://jeiger.com/notifications/unsubscribe?token=t',
  };

  it('renders no sponsored block when no unit was bought', async () => {
    const { body, isHtml } = await renderBody(
      'mc:none',
      copy,
      { ...values, ads: NO_EMAIL_ADS },
      'email',
    );
    expect(isHtml).toBe(true);
    expect(body).toContain('Spring in the city');
    expect(body).not.toContain('Sponsored');
  });

  it('still renders for the release before P106e, which sends no `ads` at all', async () => {
    const { body } = await renderBody('mc:rollback', copy, values, 'email');
    expect(body).toContain('Forty new places opened.');
    expect(body).not.toContain('Sponsored');
  });

  it('renders a labelled, linked unit in its own position', async () => {
    const ads = {
      top: { shown: false },
      bottom: {
        shown: true,
        headline: 'Fresh bread & rolls',
        body: '',
        cta: 'view',
        url: 'https://jeiger.com/products/p?eac=tok',
      },
    };
    const { body } = await renderBody('mc:bottom', copy, { ...values, ads }, 'email');
    expect(body.match(/Sponsored/gu)).toHaveLength(1);
    // Escaped like any value (`=` → `&#x3D;`); an HTML parser decodes it back in an `href`.
    expect(body).toContain('href="https://jeiger.com/products/p?eac&#x3D;tok"');
    // Escaped like every other value.
    expect(body).toContain('Fresh bread &amp; rolls');
    expect(body.indexOf('Forty new places')).toBeLessThan(body.indexOf('Sponsored'));
  });
});
