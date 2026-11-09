/**
 * The English copy for the three Reviews & content templates P50 fires
 * (`EVT-9`, `SOC-4`, `GRP-4`; feature map §19, §10, §32 "comment", "like",
 * "discussion"; ADR-058).
 *
 * `reviews_content.comment` and `reviews_content.like` are push-and-inbox
 * nudges, as the catalogue declares; `reviews_content.discussion` is the one
 * that may also be mailed, because following a discussion is asking to hear
 * about it. None is transactional, and the footer says so.
 *
 * The MJML frame is this file's own, for the reason `content-copy.ts` gives for
 * not sharing one. `isReply` is `'yes'` or `''`, read by Handlebars' built-in
 * `if` (the `events.saved_event_updated` arrangement). Every `deepLinkTpl` is a
 * site-relative path the trigger supplies; the body links to `{{deepLink}}`.
 */

import type { AccountCopy } from './account-copy.js';
import { emailFrame } from './email-frame.js';

function emailLayout(inner: string): string {
  return emailFrame(
    `${inner}`,
    `You are receiving this because you follow this discussion on {{siteName}}. {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}`,
  );
}

export const COMMUNITY_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'reviews_content.comment': {
    push: {
      subject: '{{#if isReply}}New reply{{else}}New comment{{/if}}',
      body: '{{#if isReply}}{{actorName}} replied to your comment on {{subjectTitle}}.{{else}}{{actorName}} commented on {{subjectTitle}}.{{/if}}',
      deepLinkTpl: '{{commentUrl}}',
    },
    inbox: {
      subject: '{{#if isReply}}{{actorName}} replied to you{{else}}{{actorName}} commented{{/if}}',
      body: '{{#if isReply}}{{actorName}} replied to your comment on {{subjectTitle}}.{{else}}{{actorName}} left a comment on {{subjectTitle}}.{{/if}}',
      deepLinkTpl: '{{commentUrl}}',
    },
  },

  'reviews_content.like': {
    push: {
      subject: 'Somebody liked your post',
      body: '{{actorName}} liked what you wrote on {{subjectTitle}}.',
      deepLinkTpl: '{{contentUrl}}',
    },
    inbox: {
      subject: '{{actorName}} liked your post',
      body: '{{actorName}} liked what you wrote on {{subjectTitle}}.',
      deepLinkTpl: '{{contentUrl}}',
    },
  },

  'reviews_content.discussion': {
    email: {
      subject: 'New reply in “{{discussionTitle}}”',
      body: emailLayout(`        <mj-text>{{actorName}} replied in <strong>{{discussionTitle}}</strong>, a discussion in {{groupName}} you follow.</mj-text>
        <mj-button href="{{deepLink}}">Read the reply</mj-button>`),
      deepLinkTpl: '{{discussionUrl}}',
    },
    push: {
      subject: '{{groupName}}',
      body: '{{actorName}} replied in “{{discussionTitle}}”.',
      deepLinkTpl: '{{discussionUrl}}',
    },
    inbox: {
      subject: 'New reply in “{{discussionTitle}}”',
      body: '{{actorName}} replied in a {{groupName}} discussion you follow.',
      deepLinkTpl: '{{discussionUrl}}',
    },
  },
};
