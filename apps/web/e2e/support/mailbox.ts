/* oxlint-disable no-await-in-loop -- polling one inbox, one request at a time. */
/**
 * The local mail sink, read the way a person reads their inbox (TASK-170).
 *
 * `infra/local/docker-compose.yml` runs Mailpit, and the API's local and CI
 * `.env` send through it (`EMAIL_PROVIDER=smtp`, `SMTP_URL=…:1025`). A spec
 * that needs a mailed link reads the **message the notification worker
 * actually delivered** from Mailpit's API instead of planting a token on the
 * row (`plantInvitationLink`), so the template, the dispatcher, the worker and
 * the link it carries are all under test.
 *
 * Mailpit's API (v1.31): `GET /api/v1/search?query=to:"<address>"` lists
 * messages newest first; `GET /api/v1/message/<ID>` answers `Text` and `HTML`.
 */

const MAILPIT_URL = (process.env['MAILPIT_URL'] ?? 'http://127.0.0.1:8025').replace(/\/+$/u, '');

export const MAILBOX_REQUIRED =
  'Mailpit is not reachable — run `pnpm infra:up` (it is in infra/local/docker-compose.yml), or set MAILPIT_URL.';

interface MailpitSummary {
  readonly ID: string;
  readonly Subject: string;
  readonly To: readonly { readonly Address: string }[];
}

export async function mailboxIsUp(): Promise<boolean> {
  try {
    return (await fetch(`${MAILPIT_URL}/api/v1/info`)).ok;
  } catch {
    return false;
  }
}

/** The newest message to `address`, polled until it arrives. */
export async function waitForMail(
  address: string,
  options: { readonly timeoutMs?: number } = {},
): Promise<{ readonly subject: string; readonly text: string; readonly html: string }> {
  const deadline = Date.now() + (options.timeoutMs ?? 60_000);
  const query = new URLSearchParams({ query: `to:"${address}"` });
  for (;;) {
    const listed = (await (
      await fetch(`${MAILPIT_URL}/api/v1/search?${query.toString()}`)
    ).json()) as {
      readonly messages?: readonly MailpitSummary[];
    };
    const found = listed.messages?.find((message) =>
      message.To.some((to) => to.Address.toLowerCase() === address.toLowerCase()),
    );
    if (found !== undefined) {
      const body = (await (await fetch(`${MAILPIT_URL}/api/v1/message/${found.ID}`)).json()) as {
        readonly Text?: string;
        readonly HTML?: string;
      };
      return { subject: found.Subject, text: body.Text ?? '', html: body.HTML ?? '' };
    }
    if (Date.now() > deadline) {
      throw new Error(
        `no mail to ${address} after ${options.timeoutMs ?? 60_000} ms — is notification-worker running ` +
          '(cd apps/api && node --env-file=.env --import ./dist/telemetry/otel.js dist/notification.js)?',
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

/**
 * The invitation link in a mailed message, as a path on **this** site:
 * `/i/<eventId>?t=<token>`. The message's origin is `notification.web_base_url`
 * (a config row), which need not be the origin under test.
 */
export function invitationPathIn(
  message: { readonly text: string; readonly html: string },
  eventId: string,
): string {
  const pattern = new RegExp(`/i/${eventId}\\?t=([A-Za-z0-9_-]{20,})`, 'u');
  const match = pattern.exec(message.text) ?? pattern.exec(message.html.replaceAll('&amp;', '&'));
  if (match === null) throw new Error(`no /i/${eventId}?t=… link in the mailed invitation`);
  return `/i/${eventId}?t=${match[1]}`;
}
