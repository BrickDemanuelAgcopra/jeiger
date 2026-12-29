/**
 * One lead (P93b · feature map §21 rows 2 and 3): the project as the consumer
 * wrote it, the quote that stands, and the moves the business has.
 *
 * ## Opening it is the API's "viewed"
 *
 * This page's read is `GET …/leads/:leadId`, which marks a `new` lead
 * `viewed` and opens its inbox thread if it never opened (`LeadService.get`).
 * Nothing else in the console calls it.
 *
 * ## The answers mean what they meant when asked
 *
 * A lead carries the questions **as they were** when the project was written
 * (`project.questions`), so an answer is labelled by the question the consumer
 * saw rather than by today's questionnaire — the P67 "stored on the row" rule
 * the API already applies.
 *
 * ## The conversation is the inbox's
 *
 * A lead's thread is an ordinary business conversation (`conversationId`), so
 * the page links to it in Inbox rather than drawing a second chat: one place
 * to answer, one set of read receipts, one first-response clock.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import type { ServiceLead } from '@jeiger/contracts';
import { Badge, formatMoney } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { Panel, ReadNotice } from '@/components/panel';
import { LeadActions } from '@/components/quotes/lead-actions';
import { LeadCredit } from '@/components/quotes/lead-credit';
import { QuoteForm } from '@/components/quotes/quote-form';
import { QuotesHeader } from '@/components/quotes/quotes-header';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { QUOTES_PERMISSION } from '@/lib/quotes-nav';
import { answerText, leadActionsFor } from '@/lib/quotes-view';
import { businessPath } from '@/lib/routes';
import { membership } from '@/lib/server/memberships';
import { leadSponsorship, openServiceLead } from '@/lib/server/quotes';
import { businessCategories } from '@/lib/server/taxonomy';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('quotes');
  return { title: t('lead.title') };
}

export default async function LeadPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; leadId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, leadId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, QUOTES_PERMISSION)) return <PermissionRequired permission={QUOTES_PERMISSION} />;

  const [t, read] = await Promise.all([
    getTranslations('quotes'),
    openServiceLead(businessId, leadId),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <QuotesHeader
        businessId={businessId}
        permissions={mine.permissions}
        active=""
        done={query['done']}
      />
      {read.ok ? (
        <Lead businessId={businessId} lead={read.data} />
      ) : (
        <Panel title={t('lead.title')}>
          <ReadNotice reason={read.reason} />
        </Panel>
      )}
    </div>
  );
}

async function Lead({
  businessId,
  lead,
}: {
  readonly businessId: string;
  readonly lead: ServiceLead;
}): Promise<React.JSX.Element> {
  const [t, format, locale, categories, sponsorship] = await Promise.all([
    getTranslations('quotes'),
    getFormatter(),
    getLocale(),
    businessCategories(),
    // TASK-323 · whether this lead was a sponsored one, and its credit request.
    leadSponsorship(businessId, lead.id),
  ]);
  const category =
    (categories.ok ? categories.data : []).find((item) => item.id === lead.project.categoryId)
      ?.name ?? '—';
  const project = lead.project;
  const offered = leadActionsFor(lead);
  const csrf = <CsrfField />;
  const when = (iso: string | null): string =>
    iso === null
      ? '—'
      : format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' });

  const budget =
    project.budget === null
      ? t('lead.noBudget')
      : [project.budget.minMinor, project.budget.maxMinor]
          .map((minor) =>
            minor === null ? '…' : formatMoney(minor, project.budget?.currency ?? 'GBP', locale),
          )
          .join(' – ');

  return (
    <>
      <Panel
        title={project.title}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge size="sm" data-testid="lead-status" data-status={lead.status}>
              {t(`statuses.${lead.status}`)}
            </Badge>
            <span>{t(`sources.${lead.source}`)}</span>
          </span>
        }
      >
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          <Fact term={t('lead.category')}>{category}</Fact>
          <Fact term={t('lead.where')}>{project.locationLabel}</Fact>
          <Fact term={t('lead.timing')}>
            {project.timing === 'on_date' && project.desiredDate !== null
              ? t('lead.onDate', { date: project.desiredDate })
              : t(`timings.${project.timing}`)}
          </Fact>
          <Fact term={t('lead.budget')}>{budget}</Fact>
          <Fact term={t('lead.delivered')}>{when(lead.deliveredAt)}</Fact>
          <Fact term={t('lead.firstResponse')}>{when(lead.firstResponseAt)}</Fact>
          {project.photoMediaIds.length > 0 ? (
            <Fact term={t('lead.photos')}>
              {t('lead.photoCount', { count: project.photoMediaIds.length })}
            </Fact>
          ) : null}
        </dl>
        <p className="mt-4 whitespace-pre-line text-sm" data-testid="lead-description">
          {project.description}
        </p>

        {project.questions.length > 0 ? (
          <dl className="mt-4 grid gap-y-2 text-sm" data-testid="lead-answers">
            {project.questions.map((question) => (
              <Fact key={question.key} term={question.label}>
                {answerText(question, project.answers[question.key], {
                  yes: t('lead.yes'),
                  no: t('lead.no'),
                  none: t('lead.unanswered'),
                })}
              </Fact>
            ))}
          </dl>
        ) : null}

        {lead.declineReason === null ? null : (
          <p className="mt-4 text-sm text-foreground-muted">
            {t('lead.declinedBecause', { reason: lead.declineReason })}
          </p>
        )}

        <p className="mt-4 text-sm">
          {lead.conversationId === null ? (
            <span className="text-foreground-muted">{t('lead.noThread')}</span>
          ) : (
            <Link
              href={
                businessPath(
                  businessId,
                  `inbox/${encodeURIComponent(lead.conversationId)}`,
                ) as Route
              }
              className="text-link underline underline-offset-2"
              data-testid="lead-thread"
            >
              {t('lead.thread')}
            </Link>
          )}
        </p>
      </Panel>

      <Panel title={t('quote.heading')} description={t('quote.hint')}>
        <div className="flex flex-col gap-4">
          {lead.quote === null ? (
            <p className="text-sm text-foreground-muted">{t('quote.none')}</p>
          ) : (
            <div className="rounded-md border border-border p-3 text-sm" data-testid="lead-quote">
              <p className="font-medium">
                {lead.quote.priceType === 'on_site' || lead.quote.amountMinor === null
                  ? t('priceTypes.on_site')
                  : t(`quote.summary.${lead.quote.priceType}`, {
                      amount: formatMoney(
                        lead.quote.amountMinor,
                        lead.quote.currency ?? 'GBP',
                        locale,
                      ),
                      max:
                        lead.quote.maxAmountMinor === null
                          ? ''
                          : formatMoney(
                              lead.quote.maxAmountMinor,
                              lead.quote.currency ?? 'GBP',
                              locale,
                            ),
                    })}
              </p>
              <p className="text-foreground-muted">
                {lead.quote.expired
                  ? t('quote.expired', { date: when(lead.quote.validUntil) })
                  : t('quote.validUntil', {
                      date: when(lead.quote.validUntil),
                      revision: lead.quote.revision,
                    })}
              </p>
            </div>
          )}

          {offered.includes('quote') ? (
            <QuoteForm
              businessId={businessId}
              leadId={lead.id}
              standing={lead.quote}
              budgetCurrency={project.budget?.currency ?? null}
              csrfField={csrf}
            />
          ) : (
            <p className="text-sm text-foreground-muted" data-testid="lead-no-quote">
              {project.status === 'open' ? t('quote.closedLead') : t('quote.closedProject')}
            </p>
          )}
        </div>
      </Panel>

      {/*
       * TASK-323 · `SVC-2`. Only a lead that came through a sponsored place has
       * this panel: an organic lead cost nothing and has nothing to credit.
       */}
      {sponsorship.ok && sponsorship.data.sponsored ? (
        <Panel title={t('credit.heading')} description={t('credit.description')}>
          <LeadCredit
            businessId={businessId}
            leadId={lead.id}
            sponsorship={sponsorship.data}
            csrfField={csrf}
            locale={locale}
          />
        </Panel>
      ) : null}

      {offered.includes('decline') || offered.includes('won') ? (
        <Panel title={t('lead.movesHeading')}>
          <LeadActions
            businessId={businessId}
            leadId={lead.id}
            offered={offered}
            csrfField={csrf}
          />
        </Panel>
      ) : null}
    </>
  );
}

function Fact({
  term,
  children,
}: {
  readonly term: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex flex-col">
      <dt className="text-foreground-muted">{term}</dt>
      <dd>{children}</dd>
    </div>
  );
}
