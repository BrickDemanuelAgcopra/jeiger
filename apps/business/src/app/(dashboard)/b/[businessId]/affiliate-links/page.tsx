/**
 * The Affiliate links section: this business's standing as a partner, finding
 * another business's product or venue to link, its links with the address to
 * share, and disabling one (TASK-106p · `MON-4`; feature map §39 "affiliate
 * links on products/venues", "Affiliate link generation for businesses";
 * ADR-164 §3).
 *
 * Every route here asks `permission.marketing.manage` (PRD §12 q1114).
 *
 * ## Finding what to link, without an id
 *
 * No page on the consumer web carries a product's id — the masonry opens a
 * product on its listing's products tab, anchored by slug — so "Find what to
 * link" takes a listing's address (`/biz/<slug>`), a `/products/<id>` or
 * `/businesses/<id>` address, or a bare id, and answers a listing with its
 * live products to pick from (`findQueryOf`, then the **public** reads a
 * visitor makes). It is a GET form: finding writes nothing.
 *
 * ## A link is offered only where the service would make it
 *
 * The partner must be `active` with a contract in force (`linkWaitOf`), and a
 * target of this business's own is refused (`own_target`), so its own listing
 * and products are shown with a sentence instead of a button. The `affiliates`
 * flag is asked on the write alone (the P81b rule).
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge, Button, Input } from '@jeiger/ui';
import { affiliateTargetPath, type AffiliateLink } from '@jeiger/contracts';

import { AffiliateHeader } from '@/components/affiliate/affiliate-header';
import { AffiliateLinkForm, DisableLinkForm } from '@/components/affiliate/affiliate-forms';
import { PartnerStanding } from '@/components/affiliate/partner-standing';
import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { DataTable } from '@/components/table';
import {
  AFFILIATE_LINKS_PERMISSION,
  AFFILIATE_PROGRAM_PERMISSION,
  affiliateLinksPath,
  affiliateProgramPath,
  findQueryOf,
  linkWaitOf,
} from '@/lib/affiliate-view';
import { cursorOf } from '@/lib/certified-view';
import { can } from '@/lib/membership';
import {
  affiliateLinks,
  affiliateStanding,
  findTarget,
  type FoundTarget,
} from '@/lib/server/affiliate';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('affiliate');
  return { title: t('links.title') };
}

export default async function AffiliateLinksPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, AFFILIATE_LINKS_PERMISSION)) {
    return <PermissionRequired permission={AFFILIATE_LINKS_PERMISSION} />;
  }
  const after = cursorOf(query['after']);
  const rawFind = typeof query['find'] === 'string' ? query['find'] : '';

  const [t, standing] = await Promise.all([
    getTranslations('affiliate'),
    affiliateStanding(businessId),
  ]);
  const partner = standing.ok ? standing.data.partner : null;
  const wait = standing.ok ? linkWaitOf(partner, new Date()) : null;
  const findQuery = findQueryOf(rawFind);
  const [page, found] = await Promise.all([
    partner === null ? Promise.resolve(null) : affiliateLinks(businessId, after),
    standing.ok && wait === null && findQuery !== null
      ? findTarget(findQuery)
      : Promise.resolve(null),
  ]);
  const listPath = affiliateLinksPath(businessId);
  const csrf = <CsrfField />;

  return (
    <div className="flex flex-col gap-6">
      <AffiliateHeader
        title={t('links.title')}
        description={t('links.subtitle')}
        other={
          can(mine, AFFILIATE_PROGRAM_PERMISSION)
            ? { href: affiliateProgramPath(businessId), label: t('links.toProgram') }
            : null
        }
        done={query['done']}
      />

      <Panel title={t('standing.heading')}>
        {!standing.ok ? (
          <ReadNotice reason={standing.reason} />
        ) : partner === null ? (
          <EmptyNotice>
            {can(mine, AFFILIATE_PROGRAM_PERMISSION)
              ? t('links.notPartnerApply')
              : t('links.notPartnerAsk')}
          </EmptyNotice>
        ) : (
          <PartnerStanding partner={partner} />
        )}
      </Panel>

      {standing.ok && partner !== null ? (
        <Panel title={t('find.heading')} description={t('find.hint')}>
          {wait !== null ? (
            <EmptyNotice>
              <span data-testid="link-wait" data-wait={wait}>
                {t(`waits.${wait}`)}
              </span>
            </EmptyNotice>
          ) : (
            <div className="flex flex-col gap-4">
              <form method="get" action={listPath} className="flex flex-wrap items-end gap-2">
                <Input
                  name="find"
                  label={t('find.label')}
                  hint={t('find.example')}
                  defaultValue={rawFind}
                  maxLength={500}
                  data-testid="affiliate-find"
                />
                <div>
                  <Button type="submit" variant="secondary" data-testid="affiliate-find-submit">
                    {t('find.submit')}
                  </Button>
                </div>
              </form>
              {rawFind.length === 0 ? null : findQuery === null ? (
                <EmptyNotice>
                  <span data-testid="find-unreadable">{t('find.unreadable')}</span>
                </EmptyNotice>
              ) : found === null ? (
                <EmptyNotice>
                  <span data-testid="find-none">{t('find.none')}</span>
                </EmptyNotice>
              ) : (
                <Found businessId={businessId} found={found} csrf={csrf} />
              )}
            </div>
          )}
        </Panel>
      ) : null}

      {page === null ? null : (
        <Panel title={t('links.heading')} description={t('links.hint')}>
          {!page.ok ? (
            <ReadNotice reason={page.reason} />
          ) : (
            <div className="flex flex-col gap-4">
              <LinkTable businessId={businessId} links={page.data.items} csrf={csrf} />
              <nav aria-label={t('links.pages')} className="flex flex-wrap gap-4 text-sm">
                {after === undefined ? null : (
                  <Link href={listPath as Route} prefetch={false} className="text-link underline">
                    {t('firstPage')}
                  </Link>
                )}
                {page.data.nextAfter === null ? null : (
                  <Link
                    href={`${listPath}?after=${page.data.nextAfter}` as Route}
                    prefetch={false}
                    className="text-link underline"
                    data-testid="links-next"
                  >
                    {t('nextPage')}
                  </Link>
                )}
              </nav>
            </div>
          )}
        </Panel>
      )}
    </div>
  );
}

/** What a search found: a listing with its products, or one product — own targets explained. */
async function Found({
  businessId,
  found,
  csrf,
}: {
  readonly businessId: string;
  readonly found: FoundTarget;
  readonly csrf: React.ReactNode;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('affiliate');
  if (found.kind === 'product') {
    const own = found.product.businessId === businessId;
    return (
      <div className="flex flex-col gap-2" data-testid="found-product">
        <p className="type-label">{found.product.name}</p>
        {own ? (
          <EmptyNotice>{t('find.own')}</EmptyNotice>
        ) : (
          <AffiliateLinkForm
            businessId={businessId}
            targetKind="product"
            targetId={found.product.id}
            targetName={found.product.name}
            csrfField={csrf}
          />
        )}
      </div>
    );
  }

  const own = found.listing.id === businessId;
  return (
    <div className="flex flex-col gap-4" data-testid="found-venue">
      <div className="flex flex-col gap-2">
        <p className="type-label">{t('find.venue', { name: found.listing.name })}</p>
        {own ? (
          <EmptyNotice>{t('find.own')}</EmptyNotice>
        ) : (
          <AffiliateLinkForm
            businessId={businessId}
            targetKind="venue"
            targetId={found.listing.id}
            targetName={found.listing.name}
            csrfField={csrf}
          />
        )}
      </div>
      {own ? null : found.products.length === 0 ? (
        <EmptyNotice>{t('find.noProducts')}</EmptyNotice>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-foreground-muted">{t('find.products')}</p>
          <ul className="flex flex-col gap-3" data-testid="found-products">
            {found.products.map((product) => (
              <li
                key={product.id}
                className="flex flex-col gap-1 rounded-md border border-border p-3"
              >
                <span className="text-sm">{product.name}</span>
                <AffiliateLinkForm
                  businessId={businessId}
                  targetKind="product"
                  targetId={product.id}
                  targetName={product.name}
                  csrfField={csrf}
                />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** The links, newest first: what each points at, the address to share, and Disable. */
async function LinkTable({
  businessId,
  links,
  csrf,
}: {
  readonly businessId: string;
  readonly links: readonly AffiliateLink[];
  readonly csrf: React.ReactNode;
}): Promise<React.JSX.Element> {
  const [t, format] = await Promise.all([getTranslations('affiliate'), getFormatter()]);
  return (
    <DataTable
      caption={t('links.heading')}
      empty={t('links.empty')}
      columns={[
        { key: 'label', header: t('links.labelColumn') },
        { key: 'share', header: t('links.share') },
        { key: 'created', header: t('links.created') },
        { key: 'state', header: t('links.state') },
        { key: 'actions', header: '' },
      ]}
      rows={links.map((link) => ({
        key: link.id,
        cells: {
          label: (
            <div className="flex flex-col gap-1">
              <span>{link.label ?? t(`targetKinds.${link.targetKind}`)}</span>
              <a
                href={new URL(affiliateTargetPath(link), link.url).toString()}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-link underline underline-offset-2"
              >
                {t('links.opens', { kind: t(`targetKinds.${link.targetKind}`) })}
              </a>
            </div>
          ),
          share: (
            <div className="flex flex-col gap-1">
              <code className="break-all text-xs" data-testid={`link-url-${link.id}`}>
                {link.url}
              </code>
              <span className="text-xs text-foreground-muted">
                {t('links.code')} <code data-testid={`link-code-${link.id}`}>{link.code}</code>
              </span>
            </div>
          ),
          created: format.dateTime(new Date(link.createdAt), { dateStyle: 'medium' }),
          state:
            link.disabledAt === null ? (
              <Badge
                size="sm"
                tone="success"
                data-testid={`link-state-${link.id}`}
                data-state="live"
              >
                {t('links.live')}
              </Badge>
            ) : (
              <Badge
                size="sm"
                tone="neutral"
                data-testid={`link-state-${link.id}`}
                data-state="disabled"
              >
                {t('links.disabledOn', {
                  date: format.dateTime(new Date(link.disabledAt), { dateStyle: 'medium' }),
                })}
              </Badge>
            ),
          actions:
            link.disabledAt === null ? (
              <DisableLinkForm
                businessId={businessId}
                linkId={link.id}
                code={link.code}
                csrfField={csrf}
              />
            ) : null,
        },
      }))}
    />
  );
}
