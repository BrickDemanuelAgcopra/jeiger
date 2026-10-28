/**
 * Notifications ▸ SMS (`NOT-1`, feature map §32, §40).
 *
 * SMS has no provider-order row, on purpose: it is Telnyx in production and a
 * console sink everywhere else, chosen by whether the credentials exist. A
 * configurable order for a single provider would be a setting with one value.
 */

import type { Metadata } from 'next';

import { ChannelScreen } from '@/components/notifications/channel-screen';
import { PageHeader } from '@/components/panel';

export const metadata: Metadata = { title: 'SMS' };

export default async function SmsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;

  return (
    <>
      <PageHeader
        title="SMS"
        description="Every trigger that fans out to SMS, and what carries it in each environment."
      />
      <ChannelScreen
        channel="sms"
        locale={one(params['locale']) ?? 'en'}
        configPrefixes={[]}
        note={
          <p className="text-sm text-foreground-muted">
            SMS is Telnyx in production and a console sink in every other environment, decided by
            whether the credentials are present rather than by a setting (without them, production
            reports SMS unavailable) — a provider order with one provider in it would be a row
            nobody ever changes. The one-time-code path is the exception worth knowing about: its
            voice fallback is <span className="font-mono">VoiceOtpService</span>, the only
            synchronous thing the notification module exports, and deliberately not a fifth channel.
          </p>
        }
      />
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}
