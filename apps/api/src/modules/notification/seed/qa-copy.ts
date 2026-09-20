/**
 * The English copy for the one Reviews & content template P83a fires
 * (`QA-1`; feature map §20 row 1 "new-answer notifications", §32 "Q&A answer").
 *
 * **One template, two sentences.** The person who asked is told their question
 * was answered; somebody who followed it is told a question they follow was.
 * `isAsker` is `'yes'` or `''`, read by Handlebars' built-in `if` — the
 * `reviews_content.comment` arrangement, and the reason this is one template
 * rather than two: the service sends one trigger per recipient anyway (P60),
 * so the difference is a sentence, not a key.
 *
 * **`deepLinkTpl` is a literal path**, `QA_DEEP_LINK_TEMPLATES.question`, not
 * a variable holding a URL. `DeepLinkTemplateSchema` reads the latter as no
 * link at all, which is what PRD §12 q541 found sixty-eight seeded rows doing;
 * `seed-and-dto.test.ts` holds this file to the contracts path so the copy and
 * `apps/web`'s route cannot drift apart.
 *
 * The MJML frame is this file's own, for the reason `community-copy.ts` gives
 * for not sharing one. Not transactional, and the footer says so.
 */

import { QA_DEEP_LINK_TEMPLATES } from '@jeiger/contracts';

import type { AccountCopy } from './account-copy.js';

function emailLayout(inner: string): string {
  return `<mjml>
  <mj-head>
    <mj-title>{{subject}}</mj-title>
    <mj-attributes>
      <mj-all font-family="Helvetica, Arial, sans-serif" />
      <mj-text font-size="15px" line-height="24px" color="#1f2933" />
    </mj-attributes>
  </mj-head>
  <mj-body background-color="#f4f5f7">
    <mj-section padding="24px 0 8px">
      <mj-column>
        <mj-text align="center" font-size="20px" font-weight="700">{{siteName}}</mj-text>
      </mj-column>
    </mj-section>
    <mj-section background-color="#ffffff" border-radius="12px" padding="24px">
      <mj-column>
${inner}
      </mj-column>
    </mj-section>
    <mj-section padding="8px 0 24px">
      <mj-column>
        <mj-text align="center" font-size="12px" color="#7b8794">
          You are receiving this because you asked or followed this question on {{siteName}}.
          {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}
        </mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}

export const QA_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'reviews_content.qa_answer': {
    email: {
      subject:
        '{{#if isAsker}}Your question about {{businessName}} was answered{{else}}A new answer about {{businessName}}{{/if}}',
      body: emailLayout(`        <mj-text>{{#if isAsker}}Somebody answered your question about <strong>{{businessName}}</strong>.{{else}}A question you follow about <strong>{{businessName}}</strong> has a new answer.{{/if}}</mj-text>
        <mj-text color="#7b8794">“{{questionExcerpt}}”</mj-text>
        <mj-text>{{answerExcerpt}}</mj-text>
        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">Read the answer</mj-button>`),
      deepLinkTpl: QA_DEEP_LINK_TEMPLATES.question,
    },
    push: {
      subject: '{{businessName}}',
      body: '{{#if isAsker}}Your question was answered: “{{questionExcerpt}}”{{else}}New answer to “{{questionExcerpt}}”{{/if}}',
      deepLinkTpl: QA_DEEP_LINK_TEMPLATES.question,
    },
    inbox: {
      subject:
        '{{#if isAsker}}Your question was answered{{else}}New answer to a question you follow{{/if}}',
      body: '{{#if isAsker}}Somebody answered your question about {{businessName}}.{{else}}A question you follow about {{businessName}} has a new answer.{{/if}} “{{questionExcerpt}}”',
      deepLinkTpl: QA_DEEP_LINK_TEMPLATES.question,
    },
  },
};
