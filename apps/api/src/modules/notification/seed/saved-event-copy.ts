/**
 * The English copy for the saved-event notice P49 fires from `modules/event`
 * (`EVT-9`; feature map §32 Events: "saved-event update"; PRD §12 q265, q277).
 *
 * One template for both news items a saver cares about, because the catalogue
 * has one key: `cancelled` is `'yes'` for a cancellation and `''` for a change,
 * which Handlebars' built-in `if` reads without a custom helper. Push and inbox
 * only, as the catalogue declares — somebody who saved an event bookmarked it;
 * they did not ask for mail about it.
 */

import type { AccountCopy } from './account-copy.js';

export const SAVED_EVENT_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'events.saved_event_updated': {
    push: {
      subject: '{{#if cancelled}}Saved event cancelled{{else}}Saved event changed{{/if}}',
      body: '{{#if cancelled}}{{eventTitle}} has been cancelled.{{else}}{{eventTitle}} was updated. It starts {{startsAt}}.{{/if}}',
      deepLinkTpl: '{{eventUrl}}',
    },
    inbox: {
      subject: '{{#if cancelled}}Cancelled: {{eventTitle}}{{else}}Changed: {{eventTitle}}{{/if}}',
      body: '{{#if cancelled}}An event you saved has been cancelled.{{else}}An event you saved has changed. It starts {{startsAt}}.{{/if}}',
      deepLinkTpl: '{{eventUrl}}',
    },
  },
};
