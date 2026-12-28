/**
 * The seeded rows and the DTO validators.
 *
 * The seed is worth its own test because it is what the migration writes and
 * `pnpm db:seed` re-applies: the two properties that matter are that the seven
 * Account templates arrive with copy and enabled, and that every other
 * catalogued template arrives empty and **off** — a template that has never been
 * fired must not start sending because a migration created it.
 */

import {
  DeepLinkTemplateSchema,
  DASHBOARD_DEEP_LINK_TEMPLATES,
  EVENT_DEEP_LINK_TEMPLATE,
  NOTIFICATION_TEMPLATES,
  RESTAURANT_DEEP_LINK_TEMPLATES,
  eventPagePath,
  reservationPath,
  templateChannelPairs,
  waitlistPartyPath,
} from '@jeiger/contracts';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { describe, expect, it } from 'vitest';

import { ACCOUNT_COPY } from '../../../src/modules/notification/seed/account-copy.js';
import { BUSINESS_COPY } from '../../../src/modules/notification/seed/business-copy.js';
import { CONTENT_COPY } from '../../../src/modules/notification/seed/content-copy.js';
import { INVITATION_COPY } from '../../../src/modules/notification/seed/invitation-copy.js';
import { RSVP_COPY } from '../../../src/modules/notification/seed/rsvp-copy.js';
import { RSVP_TICKET_COPY } from '../../../src/modules/notification/seed/rsvp-ticket-copy.js';
import { RSVP_DUES_COPY } from '../../../src/modules/notification/seed/rsvp-dues-copy.js';
import { RSVP_FUNDRAISING_COPY } from '../../../src/modules/notification/seed/rsvp-fundraising-copy.js';
import { RSVP_WAITLIST_COPY } from '../../../src/modules/notification/seed/rsvp-waitlist-copy.js';
import { SAVED_EVENT_COPY } from '../../../src/modules/notification/seed/saved-event-copy.js';
import { COMMUNITY_COPY } from '../../../src/modules/notification/seed/community-copy.js';
import { RPS_COPY } from '../../../src/modules/notification/seed/rps-copy.js';
import { DATING_COPY } from '../../../src/modules/notification/seed/dating-copy.js';
import { GIFT_COPY } from '../../../src/modules/notification/seed/gift-copy.js';
import { SETTLEMENT_COPY } from '../../../src/modules/notification/seed/settlement-copy.js';
import { ADS_COPY } from '../../../src/modules/notification/seed/ads-copy.js';
import { BUSINESS_PAGE_COPY } from '../../../src/modules/notification/seed/business-page-copy.js';
import { QA_COPY } from '../../../src/modules/notification/seed/qa-copy.js';
import { BROADCAST_COPY } from '../../../src/modules/notification/seed/broadcast-copy.js';
import { MARKETING_COPY } from '../../../src/modules/notification/seed/marketing-copy.js';
import { PUBLIC_API_COPY } from '../../../src/modules/notification/seed/public-api-copy.js';
import { PARTNER_BILLING_COPY } from '../../../src/modules/notification/seed/partner-billing-copy.js';
import { RECEPTIONIST_COPY } from '../../../src/modules/notification/seed/receptionist-copy.js';
import { ORGANIZATION_COPY } from '../../../src/modules/notification/seed/organization-copy.js';
import { CO_BRAND_COPY } from '../../../src/modules/notification/seed/co-brand-copy.js';
import { COHOST_COPY } from '../../../src/modules/notification/seed/cohost-copy.js';
import { MEETUP_INVITATION_COPY } from '../../../src/modules/notification/seed/meetup-invitation-copy.js';
import { TOURNAMENT_COPY } from '../../../src/modules/notification/seed/tournament-copy.js';
import { TOURNAMENT_HOLD_COPY } from '../../../src/modules/notification/seed/tournament-hold-copy.js';
import { VENUE_MANUAL_PAYMENT_COPY } from '../../../src/modules/notification/seed/venue-manual-payment-copy.js';
import { VENUE_WAITLIST_COPY } from '../../../src/modules/notification/seed/venue-waitlist-copy.js';
import { SURVEY_COPY } from '../../../src/modules/notification/seed/survey-copy.js';
import { RESTAURANT_COPY } from '../../../src/modules/notification/seed/restaurant-copy.js';
import { BUSINESS_STAFF_COPY } from '../../../src/modules/notification/seed/business-staff-copy.js';
import { SERVICES_COPY } from '../../../src/modules/notification/seed/services-copy.js';
import { VENUE_COPY } from '../../../src/modules/notification/seed/venue-copy.js';
import { EVENT_COPY } from '../../../src/modules/notification/seed/event-copy.js';
import { GROUP_COPY } from '../../../src/modules/notification/seed/group-copy.js';
import {
  insertTemplateDefaults,
  SEED_LOCALE,
  TEMPLATE_COUNT,
  templateDefaultRows,
} from '../../../src/modules/notification/seed/notification-template-defaults.js';
import {
  SetTemplateDto,
  TemplateAddressParamDto,
  UnsubscribeBodyDto,
} from '../../../src/modules/notification/dto/notifications.dto.js';
import { looksLikeMjml, renderBody } from '../../../src/modules/notification/pipeline/renderer.js';

describe('templateDefaultRows', () => {
  const rows = templateDefaultRows();

  it('is one row per catalogued (key, channel) pair', () => {
    expect(rows).toHaveLength(templateChannelPairs().length);
    expect(TEMPLATE_COUNT).toBe(NOTIFICATION_TEMPLATES.length);
  });

  it('seeds everything at the default locale', () => {
    expect(new Set(rows.map((row) => row.locale))).toEqual(new Set([SEED_LOCALE]));
    expect(SEED_LOCALE).toBe('en');
  });

  it('enables exactly the templates that have copy, and no others', () => {
    // The rule is "copy ships with the prompt that fires the trigger": P09's ten
    // Account keys, P19's `business.submission_verify` and P22's three Reviews &
    // content keys — the triggers code actually fires today. A key enabled with
    // no copy would send blank messages; a key with copy left disabled would
    // look pending and never arrive.
    const enabled = rows.filter((candidate) => candidate.enabled);
    expect(new Set(enabled.map((candidate) => candidate.key))).toEqual(
      new Set(
        NOTIFICATION_TEMPLATES.filter((definition) => !definition.placeholder).map(
          (definition) => definition.key,
        ),
      ),
    );
    for (const candidate of enabled) {
      expect(candidate.body.trim().length).toBeGreaterThan(0);
    }
  });

  it('ships every placeholder template empty *and* disabled', () => {
    // Either alone would be worse than both: an enabled empty template sends
    // blank messages, and a disabled one carrying copy looks ready.
    const placeholders = new Set<string>(
      NOTIFICATION_TEMPLATES.filter((definition) => definition.placeholder).map(
        (definition) => definition.key,
      ),
    );
    for (const candidate of rows.filter((entry) => placeholders.has(entry.key))) {
      expect(candidate.body).toBe('');
      expect(candidate.subject).toBe('');
      expect(candidate.enabled).toBe(false);
      expect(candidate.deepLinkTpl).toBeNull();
    }
  });

  it('covers every channel the Account catalogue entries declare', () => {
    for (const definition of NOTIFICATION_TEMPLATES.filter((d) => d.category === 'account')) {
      for (const channel of definition.channels) {
        const seeded = rows.find(
          (candidate) => candidate.key === definition.key && candidate.channel === channel,
        );
        expect(seeded, `${definition.key}/${channel}`).toBeDefined();
        expect(seeded?.enabled).toBe(true);
      }
    }
  });

  it('writes one statement with an unnest rather than one per row', async () => {
    const queries: { sql: string; params: unknown[] }[] = [];
    await insertTemplateDefaults({
      query: async (sql: string, params: unknown[]) => {
        queries.push({ sql, params });
        return [];
      },
    } as never);

    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('unnest(');
    // `DO NOTHING`, not an upsert: a seeder that restored defaults every deploy
    // would overwrite copy the marketing team had just edited.
    expect(queries[0]?.sql).toContain('ON CONFLICT (key, channel, locale) DO NOTHING');
    expect((queries[0]?.params ?? [])[0]).toHaveLength(rows.length);
  });
});

describe('the Account copy', () => {
  it('has an entry for every enabled seeded row', () => {
    // `BUSINESS_COPY`, `CONTENT_COPY`, `GROUP_COPY` and `EVENT_COPY` are merged in beside it
    // by the seeder: the invariant is "an enabled row has copy somewhere", not
    // "the Account file has all of it".
    const copy = {
      ...ACCOUNT_COPY,
      ...BUSINESS_COPY,
      ...CONTENT_COPY,
      ...GROUP_COPY,
      ...EVENT_COPY,
      ...VENUE_COPY,
      ...INVITATION_COPY,
      ...RSVP_COPY,
      // P86a · the waitlist promotion and its expiry.
      ...RSVP_WAITLIST_COPY,
      // P86b · the ticket purchase, its refund and the organizer's payout.
      ...RSVP_TICKET_COPY,
      // P103a · the seven membership dues notices.
      ...RSVP_DUES_COPY,
      ...RSVP_FUNDRAISING_COPY,
      ...SAVED_EVENT_COPY,
      ...COMMUNITY_COPY,
      ...RPS_COPY,
      // P67 · the match, the match message and the expiring-match notice.
      ...DATING_COPY,
      // P76 · the gift family.
      ...GIFT_COPY,
      // P77 · what a cost-share payer owes, was charged and got back.
      ...SETTLEMENT_COPY,
      // P79 · a campaign's review outcome and a failed advertising charge.
      ...ADS_COPY,
      // P80 · the Request-a-Quote lead, quote and appointment notices.
      ...SERVICES_COPY,
      // P81 · the reservation and waitlist notices.
      ...RESTAURANT_COPY,
      // P82 · the business post notice a follower gets.
      ...BUSINESS_PAGE_COPY,
      // P83a · the new-answer notice the asker and the followers get.
      ...QA_COPY,
      // P85d · the guest experience survey, texted and emailed.
      ...SURVEY_COPY,
      // P88a · the organizer broadcast.
      ...BROADCAST_COPY,
      // P90d · a platform campaign.
      ...MARKETING_COPY,
      // P91b · a failed API invoice and a usage alert.
      ...PUBLIC_API_COPY,
      ...PARTNER_BILLING_COPY,
      // P99a · the receptionist's texted link and its message notice.
      ...RECEPTIONIST_COPY,
      // P101b · a lead an organization's routing rules sent to somebody.
      ...ORGANIZATION_COPY,
      // q1012 · an organization asks a listing to co-brand an advertisement.
      ...CO_BRAND_COPY,
      // TASK-171 · `EVT-14`: the co-host notices.
      ...COHOST_COPY,
      // TASK-174 · the Meetup invitation, its reminder and a blast to an emailed guest.
      ...MEETUP_INVITATION_COPY,
      // TASK-244i · `TRN-9`: the tournament notices.
      ...TOURNAMENT_COPY,
      // TASK-247c · a tournament's venue-hold request and the venue's answer.
      ...TOURNAMENT_HOLD_COPY,
      // TASK-243n · lanes held for the head of a venue waitlist.
      ...VENUE_WAITLIST_COPY,
      // TASK-282 · the QR payment's proof and the venue's answer.
      ...VENUE_MANUAL_PAYMENT_COPY,
      // TASK-309 · a message, a gift sold, a guest's reservation, a new party.
      ...BUSINESS_STAFF_COPY,
    };
    for (const seeded of templateDefaultRows().filter((candidate) => candidate.enabled)) {
      expect(copy[seeded.key]?.[seeded.channel], `${seeded.key}/${seeded.channel}`).toBeDefined();
    }
  });

  it('writes every email body as MJML and every SMS body as plain text', async () => {
    for (const [key, channels] of Object.entries(ACCOUNT_COPY)) {
      for (const [channel, copy] of Object.entries(channels)) {
        if (channel === 'email') expect(looksLikeMjml(copy.body), key).toBe(true);
        else expect(looksLikeMjml(copy.body), key).toBe(false);
      }
    }
  });

  it('compiles: every email body is valid MJML once its values are supplied', async () => {
    const values = {
      siteName: 'JEIGER',
      displayName: 'Ada',
      subject: 'Subject',
      deepLink: 'https://jeiger.com/x',
      deepLinkApp: 'jeiger://x',
      unsubscribeUrl: '',
      verifyUrl: 'https://jeiger.com/verify',
      resetUrl: 'https://jeiger.com/auth/reset-password?token=x',
      // P30, `AUTH-3`: the change-of-address confirmation link.
      confirmUrl: 'https://jeiger.com/account/email/abc',
      restoreUrl: 'https://jeiger.com/restore',
      billingUrl: 'https://jeiger.com/billing',
      expiresInHours: 24,
      expiresInMinutes: 5,
      // P12, `AUTH-6`: the export link and the recovery acknowledgement.
      expiresAt: '2026-09-10 10:00',
      downloadUrl: 'https://jeiger.com/account/exports/abc/def',
      referenceId: '77777777-2222-4333-8444-555555555555',
      code: '123456',
      eventDescription: 'A new sign-in',
      occurredAt: '2026-09-07 10:00 UTC',
      ipCity: 'Toronto',
      restoreUntil: '2026-10-05',
      planName: 'Plus',
      amount: '$9.99',
      retryOn: '2026-09-10',
      renewsOn: '2026-10-07',
    };

    const rendered = await Promise.all(
      Object.entries(ACCOUNT_COPY).flatMap(([key, channels]) =>
        Object.entries(channels).map(async ([channel, copy]) => ({
          id: `${key}/${channel}`,
          result: await renderBody(`${key}:${channel}:seed`, copy.body, values, channel),
        })),
      ),
    );

    for (const { id, result } of rendered) {
      expect(result.body.length, id).toBeGreaterThan(0);
      expect(result.body, id).not.toContain('{{');
    }
  });

  it('renders the TASK-267 decision notice for each outcome, through the real renderer', async () => {
    const copy = BUSINESS_COPY['business.approval'];
    const base = {
      siteName: 'JEIGER',
      // Supplied by the engine; the shared email frame prints it.
      subject: 'Subject',
      unsubscribeUrl: '',
      businessName: 'Harbour Hotel',
      isAdd: true,
      dashboardUrl: 'https://business.jeiger.com/b/abc',
    };
    const outcomes = [
      { approved: true, rejected: false, needsInfo: false, note: '', expect: /was approved/u },
      {
        approved: false,
        rejected: true,
        needsInfo: false,
        note: 'Not a real address',
        expect: /was not approved/u,
      },
      { approved: false, rejected: false, needsInfo: true, note: 'Send a lease', expect: /needs/u },
    ];
    const cases = outcomes.flatMap(({ expect: words, ...flags }) =>
      (['email', 'inbox'] as const).map((channel) => ({ words, flags, channel })),
    );
    const rendered = await Promise.all(
      cases.map(async ({ words, flags, channel }) => {
        const values = { ...base, ...flags };
        const id = `approval:${channel}:${words.source}`;
        return {
          words,
          flags,
          channel,
          body: (await renderBody(id, copy?.[channel]?.body ?? '', values, channel)).body,
          title: (
            await renderBody(`${id}:subject`, copy?.[channel]?.subject ?? '', values, 'inbox')
          ).body,
        };
      }),
    );
    for (const { words, flags, channel, body, title } of rendered) {
      expect(body, channel).toMatch(words);
      expect(body, channel).not.toContain('{{');
      expect(title.trim().length, `${channel} subject`).toBeGreaterThan(0);
      if (flags.note !== '') expect(body, channel).toContain(flags.note);
      if (channel === 'email') expect(body).toContain(base.dashboardUrl);
    }
  });

  it('compiles the P22 content copy too, and keeps its non-email bodies plain', async () => {
    // The same two properties the Account copy is held to, for the three keys
    // P22 fires. An invalid MJML body would be seeded, enabled, and would fail
    // at dispatch — long after anybody was looking at this file.
    const values = {
      siteName: 'JEIGER',
      subject: 'Subject',
      deepLink: 'https://jeiger.com/x',
      deepLinkApp: 'jeiger://x',
      unsubscribeUrl: '',
      entityName: 'Blue Bottle',
      reviewerName: 'Ada',
      rating: '4/5',
      reviewUrl: '/reviews/77777777-2222-4333-8444-555555555555',
      inviterName: 'Ada',
      collectionName: 'Weekend in Lisbon',
      collectionUrl: '/collections/77777777-2222-4333-8444-555555555555',
    };

    const rendered = await Promise.all(
      Object.entries(CONTENT_COPY).flatMap(([key, channels]) =>
        Object.entries(channels).map(async ([channel, copy]) => {
          expect(looksLikeMjml(copy.body), `${key}/${channel}`).toBe(channel === 'email');
          return {
            id: `${key}/${channel}`,
            result: await renderBody(`${key}:${channel}:seed`, copy.body, values, channel),
          };
        }),
      ),
    );

    for (const { id, result } of rendered) {
      expect(result.body.length, id).toBeGreaterThan(0);
      expect(result.body, id).not.toContain('{{');
    }
  });

  it('gives every P22 deep link a site-relative path, never an absolute URL', () => {
    // `buildDeepLinks` refuses anything that is not a safe path, and it refuses
    // it at dispatch — which is a failed job rather than a message with a dead
    // link, but only if the template was written this way in the first place.
    for (const channels of Object.values(CONTENT_COPY)) {
      for (const copy of Object.values(channels)) {
        // A variable holding a path, or (TASK-309) a dashboard path itself.
        expect(copy.deepLinkTpl).toMatch(
          /^(?:\{\{[a-zA-Z]+\}\}|\/b\/\{\{businessId\}\}\/[a-z]+)$/u,
        );
      }
    }
  });

  /*
   * P42 · `GRP-2`. The two group templates, held to the same three properties
   * the P22 ones are: MJML on email and nothing else, every declared variable
   * actually substituted, and a site-relative deep link.
   */
  it('renders both P42 group templates with nothing left unsubstituted', async () => {
    const values = {
      siteName: 'JEIGER',
      subject: 'Subject',
      deepLink: 'https://jeiger.com/x',
      deepLinkApp: 'jeiger://x',
      unsubscribeUrl: '',
      groupName: 'Tuesday Bakers',
      requesterName: 'Ada',
      groupUrl: '/groups/tuesday-bakers',
    };

    const rendered = await Promise.all(
      Object.entries(GROUP_COPY).flatMap(([key, channels]) =>
        Object.entries(channels).map(async ([channel, copy]) => {
          expect(looksLikeMjml(copy.body), `${key}/${channel}`).toBe(channel === 'email');
          return {
            id: `${key}/${channel}`,
            result: await renderBody(`${key}:${channel}:seed`, copy.body, values, channel),
          };
        }),
      ),
    );

    for (const { id, result } of rendered) {
      expect(result.body.length, id).toBeGreaterThan(0);
      expect(result.body, id).not.toContain('{{');
    }
  });

  it('gives every P42 deep link a site-relative path, never an absolute URL', () => {
    for (const channels of Object.values(GROUP_COPY)) {
      for (const copy of Object.values(channels)) {
        expect(copy.deepLinkTpl).toMatch(/^\{\{[a-zA-Z]+\}\}$/u);
      }
    }
  });

  /*
   * P43 · `EVT-3`. The announcement a published group event sends, held to the
   * same properties as P42's: MJML on email only, every variable substituted,
   * a site-relative deep link.
   */
  /*
   * P44 · `EVT-4`, `RST-4`. The venue request, the theme-product notice and the
   * venue's decision, held to the same properties.
   */
  it('renders the three P44 venue templates with nothing left unsubstituted', async () => {
    const values = {
      siteName: 'JEIGER',
      subject: 'Subject',
      deepLink: 'https://jeiger.com/x',
      deepLinkApp: 'jeiger://x',
      unsubscribeUrl: '',
      businessName: 'The Old Hall',
      venueName: 'The Old Hall',
      eventTitle: 'Bake-off',
      slotStart: '2030-06-01T17:30:00.000Z',
      partySize: '12',
      productNames: 'Sourdough loaf',
      decision: 'accepted your venue request',
      detail: 'See you then.',
      inboxUrl: '/b/b1/inbox/c1',
      businessId: 'b1',
      conversationId: 'c1',
      eventUrl: '/events/e1',
    };
    for (const [key, channels] of Object.entries(VENUE_COPY)) {
      for (const [channel, copy] of Object.entries(channels)) {
        expect(looksLikeMjml(copy.body), `${key}/${channel}`).toBe(channel === 'email');
        expect(copy.deepLinkTpl, `${key}/${channel}`).toBeDefined();
        // oxlint-disable-next-line no-await-in-loop -- eight renders, order irrelevant
        const result = await renderBody(`${key}:${channel}:seed`, copy.body, values, channel);
        expect(result.body, `${key}/${channel}`).not.toContain('{{');
      }
    }
  });

  it('renders the P43 event announcement with nothing left unsubstituted', async () => {
    const values = {
      siteName: 'JEIGER',
      subject: 'Subject',
      deepLink: 'https://jeiger.com/x',
      deepLinkApp: 'jeiger://x',
      unsubscribeUrl: '',
      groupName: 'Tuesday Bakers',
      eventTitle: 'Bake-off',
      startsAt: '2030-06-01T17:30:00.000Z',
      eventUrl: '/events/e1',
    };
    for (const [key, channels] of Object.entries(EVENT_COPY)) {
      for (const [channel, copy] of Object.entries(channels)) {
        expect(looksLikeMjml(copy.body), `${key}/${channel}`).toBe(channel === 'email');
        expect(copy.deepLinkTpl).toMatch(/^\{\{[a-zA-Z]+\}\}$/u);
        // oxlint-disable-next-line no-await-in-loop -- three renders, order irrelevant
        const result = await renderBody(`${key}:${channel}:seed`, copy.body, values, channel);
        expect(result.body, `${key}/${channel}`).not.toContain('{{');
      }
    }
  });

  it('keeps the OTP SMS inside one GSM-7 segment for a six-digit code', async () => {
    // A concatenated message is billed per segment.
    const rendered = await renderBody(
      'account.otp:sms:seed',
      ACCOUNT_COPY['account.otp']?.['sms']?.body ?? '',
      { siteName: 'JEIGER', code: '123456', expiresInMinutes: 5 },
      'sms',
    );
    expect(rendered.body.length).toBeLessThanOrEqual(160);
  });

  it('puts no link in the OTP SMS, because that is what every phishing kit sends', () => {
    expect(ACCOUNT_COPY['account.otp']?.['sms']?.body).not.toMatch(/https?:\/\//u);
  });

  it('declares a deep link only as a path', () => {
    for (const channels of Object.values(ACCOUNT_COPY)) {
      for (const copy of Object.values(channels)) {
        if (copy.deepLinkTpl !== undefined) expect(copy.deepLinkTpl).toMatch(/^\/(?!\/)/u);
      }
    }
  });
});

/*
 * ---------------------------------------------------------------------------
 * DTO validation
 * ---------------------------------------------------------------------------
 */

async function errorsOf<T extends object>(
  cls: new () => T,
  payload: Record<string, unknown>,
): Promise<string[]> {
  const instance = plainToInstance(cls, payload);
  const errors = await validate(instance, { whitelist: true, forbidNonWhitelisted: true });
  return errors.flatMap((error) => Object.values(error.constraints ?? {}));
}

describe('TemplateAddressParamDto', () => {
  it('accepts a catalogued address', async () => {
    expect(
      await errorsOf(TemplateAddressParamDto, {
        key: 'account.otp',
        channel: 'sms',
        locale: 'en-GB',
      }),
    ).toEqual([]);
  });

  it('refuses an uncatalogued key', async () => {
    // A template no code fires is a manager entry that looks like it is doing
    // something and is not.
    const errors = await errorsOf(TemplateAddressParamDto, {
      key: 'account.nope',
      channel: 'sms',
      locale: 'en',
    });
    expect(errors.join(' ')).toMatch(/catalogued notification template/u);
  });

  it('refuses a channel outside the four and a locale that is not BCP-47', async () => {
    expect(
      (
        await errorsOf(TemplateAddressParamDto, {
          key: 'account.otp',
          channel: 'voice',
          locale: 'en',
        })
      ).join(' '),
    ).toMatch(/channel/u);
    expect(
      (
        await errorsOf(TemplateAddressParamDto, {
          key: 'account.otp',
          channel: 'sms',
          locale: 'en_GB',
        })
      ).join(' '),
    ).toMatch(/BCP-47/u);
  });
});

describe('SetTemplateDto', () => {
  it('accepts a minimal write', async () => {
    expect(await errorsOf(SetTemplateDto, { body: 'Hi', enabled: false })).toEqual([]);
  });

  it('accepts the three admin-editable JSON objects', async () => {
    expect(
      await errorsOf(SetTemplateDto, {
        body: 'Hi',
        enabled: true,
        delayPolicy: { kind: 'batched', windowMinutes: 30 },
        audienceRule: { countries: ['CA'], userTypes: ['consumer'] },
        frequencyCap: { max: 1, windowMinutes: 1_440 },
        throttle: { maxPerWindow: 100, windowMinutes: 60 },
      }),
    ).toEqual([]);
  });

  it('reports the zod issue path, so a form can highlight the right field', async () => {
    const errors = await errorsOf(SetTemplateDto, {
      body: 'Hi',
      enabled: true,
      delayPolicy: { kind: 'scheduled', delayMinutes: -1 },
    });
    expect(errors.join(' ')).toMatch(/delayPolicy\./u);
  });

  it('refuses an audience dimension that does not exist', async () => {
    // A rule an administrator believes restricts to Canada but does not is the
    // worst failure this object has.
    const errors = await errorsOf(SetTemplateDto, {
      body: 'Hi',
      enabled: true,
      audienceRule: { contries: ['CA'] },
    });
    expect(errors.join(' ')).toMatch(/audienceRule/u);
  });

  it('refuses an unknown property outright', async () => {
    expect(
      (await errorsOf(SetTemplateDto, { body: 'Hi', enabled: true, isAdmin: true })).join(' '),
    ).toMatch(/isAdmin/u);
  });
});

describe('UnsubscribeBodyDto', () => {
  it('accepts the RFC 8058 form body a mail client posts', async () => {
    // Without this field, `forbidNonWhitelisted` would answer 400 to every Gmail
    // and Yahoo one-click unsubscribe.
    expect(await errorsOf(UnsubscribeBodyDto, { 'List-Unsubscribe': 'One-Click' })).toEqual([]);
  });

  it('accepts an empty body, which is what the confirmation page posts', async () => {
    expect(await errorsOf(UnsubscribeBodyDto, {})).toEqual([]);
  });

  it('still refuses anything else', async () => {
    expect((await errorsOf(UnsubscribeBodyDto, { userId: 'u1' })).join(' ')).toMatch(/userId/u);
  });
});

/*
 * P60 · `RPS-1`…`RPS-5`. The RPS family held to the properties every other
 * family is: MJML on email and nothing else, every declared variable actually
 * substituted, and every live message carrying the Play path.
 */
describe('the RPS copy', () => {
  const values = {
    siteName: 'JEIGER',
    subject: 'Subject',
    deepLink: 'https://jeiger.com/play/x',
    deepLinkApp: 'jeiger://play/x',
    unsubscribeUrl: '',
    gameId: '77777777-2222-4333-8444-555555555555',
    eventId: '77777777-2222-4333-8444-666666666666',
    eventTitle: 'Dinner at Lupa',
    challengerName: 'Ada',
    challengeeName: 'Ravi',
    inviteUrl: 'https://jeiger.com/i/x?t=abc',
    startsAt: '2026-10-02T19:00:00.000Z',
    venueName: 'Lupa',
    products: [{ name: 'Tasting menu', priceText: '€40.00', imageUrl: '' }],
    expiresAt: '2026-10-01T19:00:00.000Z',
    bestOf: 3,
    cycleNo: 2,
    minutesLeft: 30,
    scoreText: 'You 1, your opponent 0',
    outcomeText: 'You won, so Ravi pays for Dinner at Lupa.',
  };

  it('renders every channel of every RPS key with nothing left unsubstituted', async () => {
    for (const [key, channels] of Object.entries(RPS_COPY)) {
      const declared = NOTIFICATION_TEMPLATES.find((definition) => definition.key === key);
      expect(declared, key).toBeDefined();
      expect(Object.keys(channels).toSorted(), key).toEqual(
        [...(declared?.channels ?? [])].toSorted(),
      );

      for (const [channel, copy] of Object.entries(channels)) {
        expect(looksLikeMjml(copy.body), `${key}/${channel}`).toBe(channel === 'email');
        // oxlint-disable-next-line no-await-in-loop -- a handful of renders, in order.
        const result = await renderBody(`${key}:${channel}:seed`, copy.body, values, channel);
        expect(result.body.length, `${key}/${channel}`).toBeGreaterThan(0);
        expect(result.body, `${key}/${channel}`).not.toContain('{{');
      }
    }
  });

  it('links every live-game message to /play/{{gameId}}, the challenge to the in-app form and the rest to the event', () => {
    const live = new Set(['new.rps_accepted', 'new.rps_cycle_opened', 'new.rps_countdown']);
    for (const [key, channels] of Object.entries(RPS_COPY)) {
      for (const [channel, copy] of Object.entries(channels)) {
        if (copy.deepLinkTpl === undefined) continue;
        // P61: the challenge is the invitation, so it opens the form a session answers.
        const expected = live.has(key)
          ? '/play/{{gameId}}'
          : key === 'new.rps_challenge'
            ? '/events/{{eventId}}/invitation'
            : '/events/{{eventId}}';
        expect(copy.deepLinkTpl, `${key}/${channel}`).toBe(expected);
      }
    }
  });

  it('gives an SMS a link it can render: a deep-link row or a raw invite URL', () => {
    for (const [key, channels] of Object.entries(RPS_COPY)) {
      const sms = channels['sms'];
      if (sms === undefined || !sms.body.includes('{{deepLink}}')) continue;
      expect(sms.deepLinkTpl, key).toBeDefined();
    }
  });
});

/**
 * Seeded rows whose `deep_link_tpl` is a whole URL in a variable rather than a
 * path, and which `TemplateStore` therefore reads as **having no deep link at
 * all** — a push that opens the app's front door instead of the thing it is
 * about (PRD §12 q541, found by P81's SMS integration run, which logged
 * "no longer satisfies its schema and is treated as unset").
 *
 * `DeepLinkTemplateSchema` takes a path so the apps and the web can each put
 * their own origin in front of it, so the fix is a literal path with the id as
 * a variable — `/reservations/{{reservationId}}`, the shape P81's copy uses.
 * The list is committed so that **nothing new joins it**, and so that a prompt
 * that fixes a family has to shorten it in the same commit.
 */
const DEEP_LINKS_READ_AS_UNSET: readonly string[] = [
  'business.ad_payment_failed/email',
  'business.ad_payment_failed/inbox',
  'business.ad_payment_failed/push',
  'business.ad_reviewed/email',
  'business.ad_reviewed/inbox',
  'business.ad_reviewed/push',
  'events.cancelled/email',
  'events.cancelled/inbox',
  'events.cancelled/push',
  'events.join_approved/email',
  'events.join_approved/inbox',
  'events.join_approved/push',
  'events.join_request/email',
  'events.join_request/inbox',
  'events.join_request/push',
  'events.new_event/email',
  'events.new_event/inbox',
  'events.new_event/push',
  'events.reminder/email',
  'events.reminder/push',
  'events.rsvp_confirmed/email',
  'events.rsvp_confirmed/inbox',
  'events.saved_event_updated/inbox',
  'events.saved_event_updated/push',
  'events.updated/email',
  'events.updated/inbox',
  'events.updated/push',
  'events.venue_booking_decision/email',
  'events.venue_booking_decision/inbox',
  'events.venue_booking_decision/push',
  'reviews_content.collection_invite/email',
  'reviews_content.collection_invite/inbox',
  'reviews_content.collection_invite/push',
  'reviews_content.comment/inbox',
  'reviews_content.comment/push',
  'reviews_content.discussion/email',
  'reviews_content.discussion/inbox',
  'reviews_content.discussion/push',
  'reviews_content.like/inbox',
  'reviews_content.like/push',
  'reviews_content.reply/inbox',
  'reviews_content.reply/push',
];

describe('deep links', () => {
  it('are paths, or are on the list of the ones read as unset', () => {
    const unusable = templateDefaultRows()
      .filter(
        (row) =>
          row.deepLinkTpl !== null && !DeepLinkTemplateSchema.safeParse(row.deepLinkTpl).success,
      )
      .map((row) => `${row.key}/${row.channel}`);

    expect(
      [...new Set(unusable)].toSorted(),
      'a deep link must be a path (`/events/{{eventId}}`), not a variable holding a URL',
    ).toEqual([...DEEP_LINKS_READ_AS_UNSET]);
  });

  /*
   * The Restaurant Suite's two paths are a contract between three things that
   * never import each other: this seeded copy, `apps/web`'s routes and (at
   * TASK-094) the phone's deep links. `@jeiger/contracts` is where they are
   * written, so moving a route without moving the copy fails here rather than
   * in somebody's text message.
   */
  it('sends every restaurant notice to the path `@jeiger/contracts` names', () => {
    const paths = new Set(
      Object.values(RESTAURANT_COPY).flatMap((channels) =>
        Object.values(channels)
          .map((copy) => copy.deepLinkTpl)
          .filter((template): template is string => template !== undefined),
      ),
    );

    expect([...paths].toSorted()).toEqual(
      [
        RESTAURANT_DEEP_LINK_TEMPLATES.reservation,
        RESTAURANT_DEEP_LINK_TEMPLATES.waitlistParty,
      ].toSorted(),
    );
  });

  /*
   * TASK-309 · `BIZ-14`. A member's alert opens its item on the dashboard, and
   * carries no field that could hold a message's text or a gift's code.
   */
  it('sends every staff alert to a dashboard path `@jeiger/contracts` names', async () => {
    const known: readonly string[] = Object.values(DASHBOARD_DEEP_LINK_TEMPLATES);
    const values = {
      siteName: 'JEIGER',
      subject: 'Subject',
      deepLink: 'https://jeiger.com/x',
      deepLinkApp: 'jeiger://x',
      unsubscribeUrl: '',
      businessName: 'The Old Hall',
      productName: 'Sourdough loaf',
      change: 'New reservation',
      partySize: '4',
      startsAt: '2030-06-01T17:30:00.000Z',
      businessId: 'b1',
      conversationId: 'c1',
    };
    for (const [key, channels] of Object.entries(BUSINESS_STAFF_COPY)) {
      for (const [channel, copy] of Object.entries(channels)) {
        expect(known, `${key}/${channel}`).toContain(copy.deepLinkTpl);
        expect(DeepLinkTemplateSchema.safeParse(copy.deepLinkTpl).success).toBe(true);
        expect(copy.body).not.toMatch(/\{\{(?:redeemCode|text|body|guestName)\}\}/u);
        // oxlint-disable-next-line no-await-in-loop -- eleven renders, order irrelevant
        const result = await renderBody(`${key}:${channel}:seed`, copy.body, values, channel);
        expect(result.body, `${key}/${channel}`).not.toContain('{{');
      }
    }
  });

  it('builds those templates from the same helpers the surfaces route on', () => {
    expect(RESTAURANT_DEEP_LINK_TEMPLATES.reservation).toBe(
      reservationPath('{{reservationId}}').replaceAll('%7B', '{').replaceAll('%7D', '}'),
    );
    expect(RESTAURANT_DEEP_LINK_TEMPLATES.waitlistParty).toBe(
      waitlistPartyPath('{{partyId}}').replaceAll('%7B', '{').replaceAll('%7D', '}'),
    );
  });

  /*
   * P86a · `RSVP-2`. The same contract for the two waitlist notices, and the
   * first `events.*` copy whose deep link resolves at all: P48's four still send
   * `{{eventUrl}}`, which is q541's list above.
   */
  it('sends both waitlist notices to the event path `@jeiger/contracts` names', () => {
    const templates = new Set(
      Object.values(RSVP_WAITLIST_COPY).flatMap((channels) =>
        Object.values(channels)
          .map((copy) => copy.deepLinkTpl)
          .filter((template): template is string => template !== undefined),
      ),
    );

    expect([...templates]).toEqual([EVENT_DEEP_LINK_TEMPLATE]);
    expect(EVENT_DEEP_LINK_TEMPLATE).toBe(
      eventPagePath('{{eventId}}').replaceAll('%7B', '{').replaceAll('%7D', '}'),
    );
    // And it is a path a renderer can actually use, which `{{eventUrl}}` is not.
    expect(DeepLinkTemplateSchema.safeParse(EVENT_DEEP_LINK_TEMPLATE).success).toBe(true);
    expect(DeepLinkTemplateSchema.safeParse('{{eventUrl}}').success).toBe(false);
  });

  /*
   * TASK-244i · `TRN-9` (q1368). The tournament notices open the tournament's
   * page; the emailed partner invitation carries its token and is email only,
   * so no tournament row has a deep link that could carry one.
   */
  it('links every tournament notice to a tournament path and never to a token', () => {
    for (const [key, channels] of Object.entries(TOURNAMENT_COPY)) {
      for (const [channel, copy] of Object.entries(channels)) {
        if (copy.deepLinkTpl === undefined) continue;
        expect(copy.deepLinkTpl, `${key}/${channel}`).toMatch(
          /^\/tournaments\/\{\{tournamentId\}\}/u,
        );
        expect(DeepLinkTemplateSchema.safeParse(copy.deepLinkTpl).success, key).toBe(true);
      }
    }
    expect(Object.keys(TOURNAMENT_COPY['events.tournament_partner_invited_email'] ?? {})).toEqual([
      'email',
    ]);
  });
});

/* TASK-244i · `TRN-9`: the tournament copy renders with what the notifier supplies. */
describe('the tournament copy', () => {
  const values = {
    siteName: 'JEIGER',
    subject: 'Subject',
    unsubscribeUrl: '',
    tournamentId: '77777777-2222-4333-8444-555555555555',
    tournamentTitle: 'Spring Open',
    divisionName: 'Mixed doubles',
    tournamentUrl: 'https://jeiger.com/tournaments/x',
    captainName: 'Ada',
    expiresAt: 'Jan 14, 2027, 2:00 PM',
    inviteUrl: 'https://jeiger.com/tournaments/x/join?t=abc',
    amount: '$25.00',
    dueAt: 'Jan 14, 2027, 2:15 PM',
    reason: 'Rain',
    refundNote: 'Paid entry fees are refunded in full.',
    billsUrl: 'https://jeiger.com/tournaments/x/manage',
    // TASK-244d: the match notices.
    matchLabel: 'Ana / Ben vs Cy / Dee',
    score: '11–7, 11–9',
    confirmBy: 'Jan 16, 2027, 3:00 PM',
    how: 'Confirmed by both sides.',
    courtLabel: 'Court 3',
    scheduledAt: 'Jan 16, 2027, 10:30 AM',
  };

  it('declares every key it writes and renders every channel with nothing left unsubstituted', async () => {
    for (const [key, channels] of Object.entries(TOURNAMENT_COPY)) {
      const declared = NOTIFICATION_TEMPLATES.find((definition) => definition.key === key);
      expect(declared, key).toBeDefined();
      expect(declared?.placeholder, key).toBe(false);
      expect(Object.keys(channels).toSorted(), key).toEqual(
        [...(declared?.channels ?? [])].toSorted(),
      );
      for (const [channel, copy] of Object.entries(channels)) {
        expect(looksLikeMjml(copy.body), `${key}/${channel}`).toBe(channel === 'email');
        // oxlint-disable-next-line no-await-in-loop -- a handful of renders, in order.
        const result = await renderBody(`${key}:${channel}:seed`, copy.body, values, channel);
        expect(result.body, `${key}/${channel}`).not.toContain('{{');
      }
    }
  });
});

/* TASK-247c · `TRN-6`, `RST-7` (q1417): the venue-hold notices. */
describe('the tournament venue-hold copy', () => {
  const values = {
    siteName: 'JEIGER',
    subject: 'Subject',
    deepLink: 'https://jeiger.com/x',
    unsubscribeUrl: '',
    businessId: '11111111-2222-4333-8444-555555555555',
    businessName: 'Strike Hall',
    conversationId: '22222222-2222-4333-8444-555555555555',
    tournamentId: '33333333-2222-4333-8444-555555555555',
    holdLabel: 'Spring Rollers — Open, round 1',
    startsAt: '2027-03-02T18:00:00.000Z',
    endsAt: '2027-03-02T19:30:00.000Z',
    venueName: 'Strike Hall',
    decision: 'accepted',
    detail: 'Shoes at the desk.',
  };

  it('declares both keys, links each to a path and renders every channel', async () => {
    expect(Object.keys(TOURNAMENT_HOLD_COPY).toSorted()).toEqual([
      'business.tournament_hold_request',
      'events.tournament_venue_hold_decision',
    ]);
    for (const [key, channels] of Object.entries(TOURNAMENT_HOLD_COPY)) {
      const declared = NOTIFICATION_TEMPLATES.find((definition) => definition.key === key);
      expect(declared?.placeholder, key).toBe(false);
      expect(Object.keys(channels).toSorted(), key).toEqual(
        [...(declared?.channels ?? [])].toSorted(),
      );
      for (const [channel, copy] of Object.entries(channels)) {
        // A path with ids as variables, never a URL in a variable (q541).
        expect(
          DeepLinkTemplateSchema.safeParse(copy.deepLinkTpl).success,
          `${key}/${channel}`,
        ).toBe(true);
        expect(copy.deepLinkTpl, `${key}/${channel}`).toMatch(
          key.startsWith('business.')
            ? /^\/b\/\{\{businessId\}\}\/inbox\/\{\{conversationId\}\}$/u
            : /^\/tournaments\/\{\{tournamentId\}\}\/manage$/u,
        );
        expect(looksLikeMjml(copy.body), `${key}/${channel}`).toBe(channel === 'email');
        // oxlint-disable-next-line no-await-in-loop -- six renders, in order.
        const result = await renderBody(`${key}:${channel}:seed`, copy.body, values, channel);
        expect(result.body, `${key}/${channel}`).not.toContain('{{');
      }
    }
  });
});

/* TASK-243n · `RST-6` (q1462): lanes held for the head of a venue waitlist. */
describe('the venue waitlist copy', () => {
  const values = {
    siteName: 'JEIGER',
    subject: 'Subject',
    deepLink: 'https://jeiger.com/x',
    unsubscribeUrl: '',
    eventId: '44444444-2222-4333-8444-555555555555',
    eventTitle: 'Friday bowling',
    venueName: 'Strike Hall',
    slotStart: '2027-03-05T19:00:00.000Z',
    claimMinutes: '15',
    offerExpiresAt: '2027-03-04T12:15:00.000Z',
  };

  it('declares its key, links to the event page and renders every channel', async () => {
    expect(Object.keys(VENUE_WAITLIST_COPY)).toEqual(['events.venue_waitlist_offer']);
    for (const [key, channels] of Object.entries(VENUE_WAITLIST_COPY)) {
      const declared = NOTIFICATION_TEMPLATES.find((definition) => definition.key === key);
      expect(declared?.placeholder, key).toBe(false);
      expect(Object.keys(channels).toSorted(), key).toEqual(
        [...(declared?.channels ?? [])].toSorted(),
      );
      for (const [channel, copy] of Object.entries(channels)) {
        // A path with the id as a variable, never a URL in a variable (q541).
        expect(
          DeepLinkTemplateSchema.safeParse(copy.deepLinkTpl).success,
          `${key}/${channel}`,
        ).toBe(true);
        expect(copy.deepLinkTpl, `${key}/${channel}`).toBe('/events/{{eventId}}/edit');
        expect(looksLikeMjml(copy.body), `${key}/${channel}`).toBe(channel === 'email');
        // oxlint-disable-next-line no-await-in-loop -- three renders, in order.
        const result = await renderBody(`${key}:${channel}:seed`, copy.body, values, channel);
        expect(result.body, `${key}/${channel}`).not.toContain('{{');
        expect(result.body, `${key}/${channel}`).toContain('Friday bowling');
      }
    }
  });
});
