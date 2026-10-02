/**
 * Copy for q1012's co-brand request (`ADS-3`; feature map §26 row 4
 * "co-branded"; PRD §12 q998): `business.co_brand_requested` — to every
 * marketing member of a listing an organization asks to name in a co-branded
 * advertisement.
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires
 * the trigger.** **No deep link**, for the receptionist notice's reason
 * (q834): the co-branding queue is on the business dashboard's origin, which
 * neither the phone nor the consumer web serves. The copy names where to look.
 */

import type { AccountCopy } from './account-copy.js';
import { emailLayout } from './restaurant-copy.js';

const FOOTER =
  'You are receiving this because you manage {{businessName}}’s marketing on {{siteName}}.';

export const CO_BRAND_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'business.co_brand_requested': {
    email: {
      subject: '{{organizationName}} would like to advertise with {{businessName}}',
      body: emailLayout(
        `        <mj-text><strong>{{organizationName}}</strong> asks to name <strong>{{businessName}}</strong> in its advertisement “{{headline}}”.</mj-text>
        <mj-text>Nothing runs with your name until you approve it. Open Co-branding under Ads in your business dashboard to approve or decline it.</mj-text>`,
        FOOTER,
      ),
    },
    push: {
      subject: 'A co-branding request',
      body: '{{organizationName}} asks to name {{businessName}} in an advertisement.',
    },
    inbox: {
      subject: '{{organizationName}} asks to co-brand with {{businessName}}',
      body: '“{{headline}}” waits for your approval. Open Co-branding under Ads in the business dashboard to approve or decline it.',
    },
  },
};
