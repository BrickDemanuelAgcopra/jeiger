/**
 * A listing's outbound webhooks (P93c · `INT-1`; feature map §36 row 1
 * "webhooks (retries, logs)"; P91c's routes): the endpoints, registering one,
 * and how a receiver checks what arrives — drawn by the view an
 * organization's data feeds share (P101h).
 *
 * §29 sells no tier of webhooks, so `outbound_webhooks` gates no feature key
 * and no listing route carries `@Requires()`: the service asks the flag at the
 * create alone. The page asks it for itself (`myFlagsOf`, P87e) so a form the
 * write would refuse is not drawn.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { DeveloperHeader } from '@/components/developer/developer-header';
import { WebhooksView } from '@/components/developer/webhooks-view';
import { PermissionRequired } from '@/components/section';
import { DEVELOPER_PERMISSION, businessDeveloper } from '@/lib/developer-nav';
import { can } from '@/lib/membership';
import { myFlagsOf } from '@/lib/server/flags';
import { membership } from '@/lib/server/memberships';
import { businessWebhooks } from '@/lib/webhook-owner';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('developer');
  return { title: t('tabs.webhooks') };
}

export default async function DeveloperWebhooksPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, DEVELOPER_PERMISSION)) {
    return <PermissionRequired permission={DEVELOPER_PERMISSION} />;
  }

  const [t, flags] = await Promise.all([
    getTranslations('developer'),
    myFlagsOf(['outbound_webhooks']),
  ]);

  return (
    <WebhooksView
      owner={businessWebhooks(businessId)}
      header={
        <DeveloperHeader
          owner={businessDeveloper(businessId)}
          permissions={mine.permissions}
          active="webhooks"
          done={query['done']}
        />
      }
      registration={
        flags.outbound_webhooks ? { open: true } : { open: false, sentence: t('webhooks.off') }
      }
    />
  );
}
