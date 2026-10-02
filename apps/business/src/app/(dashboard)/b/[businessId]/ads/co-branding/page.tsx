/**
 * The co-brand partner's queue (P101l · `ADS-3` over P101g's
 * `GET /businesses/:businessId/ads/co-branding`; feature map §26 row 4
 * "co-branded"; ADR-145 §3, PRD §12 q998).
 *
 * A co-branded creative puts this listing's name beside an enterprise
 * organization's brand, so this listing's own marketing member decides
 * (`permission.marketing.manage` here): approve one waiting for an answer —
 * it then goes to review — decline it, or withdraw consent from one in review
 * or running, which retires it. The answers are the variant table for the
 * `partner` (`partnerDecisionsFor`). No plan is asked of the partner; the API
 * asks `ads_creative_engine` before an approval only, so declining and
 * withdrawing never depend on a switch. Each request names the brand asking
 * (`organizationName`, q1012), so the partner never approves blind.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { decideCoBrandAction } from '@/actions/co-branding.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { AdsHeader } from '@/components/ads/ads-header';
import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { ADS_MARKETING } from '@/lib/ads-owner';
import { can } from '@/lib/membership';
import { partnerDecisionsFor } from '@/lib/organization-creatives';
import { membership } from '@/lib/server/memberships';
import { coBrandingQueue } from '@/lib/server/organization-ads';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('ads');
  return { title: t('tabs.coBranding') };
}

export default async function CoBrandingPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, ADS_MARKETING)) return <PermissionRequired permission={ADS_MARKETING} />;

  const [t, tCreatives, queue] = await Promise.all([
    getTranslations('ads.coBranding'),
    getTranslations('organizations.ads.creatives'),
    coBrandingQueue(businessId),
  ]);
  const csrf = <CsrfField />;

  return (
    <div className="flex flex-col gap-6">
      <AdsHeader
        businessId={businessId}
        permissions={mine.permissions}
        active="co-branding"
        done={query['done']}
      />
      <Panel title={t('title')} description={t('hint')}>
        {!queue.ok ? (
          <ReadNotice reason={queue.reason} />
        ) : queue.data.length === 0 ? (
          <EmptyNotice>{t('empty')}</EmptyNotice>
        ) : (
          <ul className="flex flex-col gap-4">
            {queue.data.map((variant) => {
              const answers = partnerDecisionsFor(variant.status);
              return (
                <li
                  key={variant.id}
                  className="flex flex-col gap-2 rounded-md border border-border p-4"
                  data-testid={`co-brand-${variant.id}`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="type-label">{variant.headline}</span>
                    <Badge
                      size="sm"
                      data-testid={`co-brand-status-${variant.id}`}
                      data-status={variant.status}
                    >
                      {tCreatives(`statuses.${variant.status}`)}
                    </Badge>
                  </div>
                  <p
                    className="text-sm text-foreground-muted"
                    data-testid={`co-brand-asker-${variant.id}`}
                  >
                    {variant.organizationName === null
                      ? t('askedByGone')
                      : t('askedBy', { name: variant.organizationName })}
                  </p>
                  {variant.body === null ? null : (
                    <p className="text-sm text-foreground-muted">{variant.body}</p>
                  )}
                  {answers.length === 0 ? (
                    <p className="text-xs text-foreground-muted">{t('settled')}</p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {answers.map((decision) => (
                        <ActionForm
                          key={decision}
                          action={decideCoBrandAction}
                          csrfField={csrf}
                          hidden={{
                            businessId,
                            variantId: variant.id,
                            decision,
                            from: variant.status,
                          }}
                          className="inline"
                        >
                          <Submit
                            size="sm"
                            variant={decision === 'approve' ? 'primary' : 'secondary'}
                            data-testid={`co-brand-${decision}-${variant.id}`}
                          >
                            {t(`answers.${decision}`)}
                          </Submit>
                        </ActionForm>
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </div>
  );
}
