/**
 * Notifications ▸ Push (`NOT-1`, feature map §32, §40).
 *
 * A push carries a deep link, which is why `notification.deep_link_scheme` and
 * `notification.web_base_url` are the two rows that matter here: they are what a
 * `deepLinkTpl` is resolved against, on both the app scheme and the web fallback.
 */

import type { Metadata } from 'next';

import { ChannelScreen } from '@/components/notifications/channel-screen';
import { PageHeader } from '@/components/panel';

export const metadata: Metadata = { title: 'Push' };

export default async function PushPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;

  return (
    <>
      <PageHeader
        title="Push"
        description="Every trigger that fans out to a device push, and where a push opens to."
      />
      <ChannelScreen
        channel="push"
        locale={one(params['locale']) ?? 'en'}
        configPrefixes={['notification.']}
        note={
          <p className="text-sm text-foreground-muted">
            A push opens to its template's deep link, resolved against{' '}
            <span className="font-mono">notification.deep_link_scheme</span> for the app and{' '}
            <span className="font-mono">notification.web_base_url</span> for the fallback. A
            template with no deep link opens the app and nothing more, which for most triggers is
            the wrong outcome rather than a neutral one.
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
