/**
 * Notifications ▸ Email (`NOT-1`, feature map §32, §40).
 *
 * The provider order is a config row; the credentials are not, and cannot be.
 * `notification.email_provider_order` lists adapters in preference order and is
 * filtered at send time to the ones whose credentials are actually deployed — so
 * a provider nobody has configured resolves out of the order rather than failing
 * a send.
 */

import type { Metadata } from 'next';

import { ChannelScreen } from '@/components/notifications/channel-screen';
import { PageHeader } from '@/components/panel';

export const metadata: Metadata = { title: 'Email' };

export default async function EmailPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;

  return (
    <>
      <PageHeader
        title="Email"
        description="Every trigger that fans out to email, and the order providers are tried in."
      />
      <ChannelScreen
        channel="email"
        locale={one(params['locale']) ?? 'en'}
        configPrefixes={['notification.']}
        note={
          <p className="text-sm text-foreground-muted">
            The order providers are tried in is{' '}
            <span className="font-mono">notification.email_provider_order</span>, below. It is
            filtered at send time to the adapters whose credentials are deployed, so a provider
            named here but not configured is skipped rather than attempted — which is why an order
            can safely list more providers than a given environment has. The credentials themselves
            are environment values and are deliberately not readable from any console.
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
