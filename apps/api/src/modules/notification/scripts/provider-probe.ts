/* oxlint-disable no-await-in-loop -- the two sends are sequential so their log
   lines are attributable, and the poll is a poll. */
/**
 * `pnpm --filter api notify:probe` — send one email and one SMS through the
 * providers this deployment is actually configured with.
 *
 * P41 · TASK-041a. PRD §11 assumes "Telnyx (or equivalent) supports SMS delivery
 * in launch regions"; this is the command that turns that assumption into an
 * observation.
 *
 *   NOTIFY_PROBE_EMAIL=you@example.com \
 *   NOTIFY_PROBE_PHONE=+15551234567 \
 *   pnpm --filter api notify:probe
 *
 * ## Why a probe exists at all when the integration tests pass
 *
 * `notification.integration.test.ts` sends through the pipeline to **Mailpit**,
 * which proves the pipeline. It cannot prove the thing that actually breaks in a
 * new environment: that `SENDGRID_API_KEY` is present and valid, that the sender
 * domain is verified, that `EMAIL_FROM_ADDRESS` is one the provider will accept,
 * and that the Telnyx messaging profile exists in the account whose API key is
 * deployed. Every one of those is a configuration fact about a deployment, and
 * every one of them fails at **send time** — which means the first person to
 * find out is a user who never received their verification link.
 *
 * ## It goes through `trigger`, like everything else
 *
 * CLAUDE.md: "Everything JEIGER tells anyone goes through
 * `NotificationsService.trigger`". A probe that called an adapter directly would
 * be testing an adapter, not the platform — it would skip suppression, the
 * preference check, throttling, the template lookup, the Handlebars/MJML render
 * and the provider-order resolution, which are five of the six ways a send goes
 * wrong.
 *
 * `account.otp` and `account.verification` are used rather than a probe-only
 * template, for the reason `seed.ts` gives about content catalogues: a template
 * nothing in the design documents names would be shipping behaviour nobody asked
 * for, and it would be the one template whose copy is never reviewed. Both are
 * `transactional`, so a recipient's preferences cannot quietly swallow the probe
 * and make a broken provider look like a working one. The variable values say
 * what they are.
 *
 * ## `trigger` enqueues and returns — so this polls, and says so
 *
 * The notification module's whole shape is that `api-core` triggers and
 * `notification-worker` delivers. This runs in a process of its own and therefore
 * proves the *real* path, including the part nobody else checks: that some worker
 * is draining the `notification` queue at all. A timeout here means either a
 * provider that did not answer or a worker that is not running, and the two look
 * different in `notification_log` — which is the point of every refusal being a
 * row.
 */

import 'reflect-metadata';

import { NestFactory } from '@nestjs/core';
import { NOTIFICATION_TEMPLATES } from '@jeiger/contracts';

import { AppModule } from '../../../app.module.js';
import { NotificationLogService } from '../notification-log.service.js';
import { NotificationsService } from '../notifications.service.js';

/** How long to wait for a worker to log a delivery attempt. */
const TIMEOUT_MS = Number(process.env['NOTIFY_PROBE_TIMEOUT_MS'] ?? 60_000);
const POLL_MS = 2_000;

const email = process.env['NOTIFY_PROBE_EMAIL']?.trim() ?? '';
const phone = process.env['NOTIFY_PROBE_PHONE']?.trim() ?? '';

if (email.length === 0 && phone.length === 0) {
  console.error(
    'notify:probe: set NOTIFY_PROBE_EMAIL, NOTIFY_PROBE_PHONE, or both.\n' +
      '  NOTIFY_PROBE_EMAIL=you@example.com pnpm --filter api notify:probe\n\n' +
      'Use an address and a number you control. This sends real messages through\n' +
      'whatever EMAIL_PROVIDER and SMS provider this deployment is configured with.',
  );
  process.exit(2);
}

const context = await NestFactory.createApplicationContext(AppModule, {
  logger: ['warn', 'error'],
});

try {
  const notifications = context.get(NotificationsService);
  const log = context.get(NotificationLogService);

  // A run marker, so two probes minutes apart are told apart in the log and in
  // whatever inbox the message lands in.
  const marker = new Date().toISOString();
  const sends: { label: string; notificationId: string }[] = [];

  if (email.length > 0) {
    const template = templateFor('account.verification');
    const result = await notifications.trigger({
      templateKey: template,
      recipients: [{ email }],
      variables: {
        displayName: 'JEIGER provider probe',
        // A URL that goes nowhere on purpose: the probe asks whether the message
        // is DELIVERED, and a real verification link in a message nobody
        // requested would be a live credential in somebody's inbox.
        verifyUrl: 'https://jeiger.com/verify-email?probe=1',
        expiresInHours: 0,
      },
      idempotencyKey: `probe:email:${marker}`,
    });
    console.log(`notify:probe: ${template} → ${email} (${result.notificationId})`);
    sends.push({ label: `email · ${template}`, notificationId: result.notificationId });
  }

  if (phone.length > 0) {
    const template = templateFor('account.otp');
    const result = await notifications.trigger({
      templateKey: template,
      recipients: [{ phone }],
      // Not a real code: nothing accepts it, and an SMS carrying a working
      // passcode is a credential sent to a number for no reason.
      variables: { code: '000000', expiresInMinutes: 0 },
      channels: ['sms'],
      idempotencyKey: `probe:sms:${marker}`,
    });
    console.log(`notify:probe: ${template} → ${phone} (${result.notificationId})`);
    sends.push({ label: `sms · ${template}`, notificationId: result.notificationId });
  }

  let failures = 0;
  for (const send of sends) {
    const rows = await waitForLog(log, send.notificationId);
    if (rows.length === 0) {
      failures += 1;
      console.error(
        `  FAIL  ${send.label}: no notification_log row after ${String(TIMEOUT_MS / 1_000)}s.\n` +
          '        Either no worker is draining the `notification` queue, or the provider\n' +
          '        has not answered. `kubectl logs deploy/notification-worker` tells them apart.',
      );
      continue;
    }
    for (const row of rows) {
      /*
       * `outcome`, not `status` — the column `notification_log` actually has, and
       * the first run of this probe read the wrong name, got `undefined`, and
       * reported FAIL for two messages that had been sent. A probe whose failure
       * mode is a false alarm is a probe nobody will trust the second time.
       *
       * Only `sent` is a pass. The other eight values are the eight documented
       * reasons a send does not happen (`DELIVERY_OUTCOMES`), and every one of
       * them is an answer to "why did this user not get it?" rather than a
       * provider that works — which is what this probe is asking about.
       */
      const outcome = String(row['outcome'] ?? 'no log row');
      const detail = [row['provider'], row['error']].filter(Boolean).map(String).join(' · ');
      const line = `${send.label}: ${outcome}${detail === '' ? '' : ` · ${detail}`}`;
      if (outcome === 'sent') {
        console.log(`  PASS  ${line}`);
      } else {
        failures += 1;
        console.error(`  FAIL  ${line}`);
      }
    }
  }

  console.log(
    `\nnotify:probe: ${String(sends.length - failures)}/${String(sends.length)} delivered. ` +
      'A refusal is a notification_log row, so "why did this not send?" is answerable.',
  );
  if (failures > 0) process.exitCode = 1;
} catch (error) {
  console.error(
    `notify:probe failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  );
  process.exitCode = 1;
} finally {
  await context.close();
}

/** Refuse a template key that has left the catalogue, rather than sending nothing. */
function templateFor(key: string): string {
  const found = NOTIFICATION_TEMPLATES.find((template) => template.key === key);
  if (found === undefined) {
    throw new Error(`"${key}" is not in NOTIFICATION_TEMPLATES; this probe needs updating.`);
  }
  return found.key;
}

async function waitForLog(
  log: NotificationLogService,
  notificationId: string,
): Promise<readonly Record<string, unknown>[]> {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    const rows = await log.findByNotificationId(notificationId);
    if (rows.length > 0) return rows;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return [];
}
