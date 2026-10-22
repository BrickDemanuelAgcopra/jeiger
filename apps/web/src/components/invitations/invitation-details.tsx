/**
 * What an invitation shows before anyone answers it (P53 · `CS-4`, `CS-5`;
 * PDD §8.4: "event summary, product pictures (Date Events), apportionment
 * table"; feature map §12).
 *
 * One component for the link and the in-app form, because PDD §8.4 says "the
 * same form appears in-app" — the two pages differ in who is asking, not in
 * what is shown. Rendered on the server from `InvitationView` alone: nothing
 * here reads another route, so the link page makes one API call.
 *
 * - **Product pictures on Date Events only**, and only the public CDN URLs the
 *   API chose (q246); a product without one is listed by name.
 * - **Under the RPS Challenge there is no table** — the loser pays (`CS-2`) —
 *   so the RPS notice replaces it, exactly as on the organizer's form.
 * - **Times are the event's zone**, as the organizer set them.
 */

import { getTranslations } from 'next-intl/server';
import {
  Badge,
  CostShareTable,
  formatMoney,
  InvitationSummary,
  type InvitationDetail,
} from '@jeiger/ui';
import { EVENT_STATE_LABELS, schemeHidesCostInputs, type InvitationView } from '@jeiger/contracts';

import { glassPanel, panelTile } from '@/components/events/panels';
import { RichText } from '@/components/rich-text';
import { Countdown } from '@/components/invitations/countdown';
import { formatEventWhen } from '@/lib/event-form';

export interface InvitationDetailsProps {
  readonly view: InvitationView;
  readonly locale: string;
  /** Server render time, so the countdown's first paint matches on the client. */
  readonly now: number;
}

export async function InvitationDetails({
  view,
  locale,
  now,
}: InvitationDetailsProps): Promise<React.JSX.Element> {
  const t = await getTranslations('invitations');
  const tEvents = await getTranslations('events');
  const when = formatEventWhen(view, locale);
  const rps = view.scheme !== null && schemeHidesCostInputs(view.scheme);
  const showProducts = view.eventType === 'date' && view.products.length > 0;

  const details: InvitationDetail[] = [
    { id: 'when', icon: 'calendar', label: t('summary.when'), value: when ?? t('summary.noDate') },
    {
      id: 'venue',
      icon: 'map-pin',
      label: t('summary.venue'),
      value: view.venue?.name ?? t('summary.noVenue'),
    },
    {
      id: 'scheme',
      icon: 'hand-coins',
      label: t('summary.scheme'),
      value: view.scheme === null ? t('summary.noScheme') : t(`scheme.${view.scheme}`),
    },
  ];
  if (!rps && view.estimate.effectiveMinor > 0) {
    details.push({
      id: 'cost',
      icon: 'percent',
      label: t('summary.cost'),
      value: formatMoney(view.estimate.effectiveMinor, view.estimate.currency, locale),
    });
  }

  return (
    // TASK-117s PR-2: the header is the page's hero panel, the rest glass.
    <div className="flex flex-col gap-6">
      <header className={glassPanel({ hero: true, className: 'gap-2' })}>
        <div className="flex flex-wrap items-center gap-2">
          <Badge size="sm">{tEvents(`new.type.${view.eventType}`)}</Badge>
          <Badge state={view.state} data-testid="invitation-state">
            {EVENT_STATE_LABELS[view.state]}
          </Badge>
        </div>
        <h1 className="type-h1" id="invitation-title">
          {view.title ?? t('untitled')}
        </h1>
        <p className="text-sm text-foreground-muted">
          {t('from', { organizer: view.organizerName })}
        </p>
        <p className="text-sm" data-testid="invitation-status">
          {t('yourStatus', { status: tEvents(`costShare.status.${view.participantStatus}`) })}
        </p>
        {view.expiresAt === null || view.form.actions.length === 0 ? null : (
          <p className="text-sm">
            {t('answerBy')} <Countdown expiresAt={view.expiresAt} now={now} locale={locale} />
          </p>
        )}
      </header>

      <section aria-labelledby="invitation-summary-heading" className={glassPanel()}>
        <h2 id="invitation-summary-heading" className="type-h3">
          {t('summary.heading')}
        </h2>
        <InvitationSummary details={details} />
      </section>

      {view.description === null || view.description.trim().length === 0 ? null : (
        <section aria-labelledby="invitation-about-heading" className={glassPanel()}>
          <h2 id="invitation-about-heading" className="type-h3">
            {tEvents('page.about')}
          </h2>
          <RichText html={view.description} className="prose text-sm" />
        </section>
      )}

      {showProducts ? (
        <section aria-labelledby="invitation-theme-heading" className={glassPanel()}>
          <h2 id="invitation-theme-heading" className="type-h3">
            {tEvents('page.theme')}
          </h2>
          <ul className="grid gap-3 sm:grid-cols-2" data-testid="invitation-products">
            {view.products.map((product) => (
              <li key={product.id} className={panelTile('flex-row items-center gap-3')}>
                {product.imageUrl === null ? null : (
                  <img
                    src={product.imageUrl}
                    alt={product.name}
                    className="size-20 rounded object-cover"
                    referrerPolicy="no-referrer"
                  />
                )}
                <span className="flex flex-col text-sm">
                  <span className="font-semibold">{product.name}</span>
                  {product.priceMinor === null || product.currency === null ? null : (
                    <span className="text-foreground-muted">
                      {formatMoney(product.priceMinor, product.currency, locale)}
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {view.scheme === null ? null : (
        <section aria-labelledby="invitation-share-heading" className={glassPanel()}>
          <h2 id="invitation-share-heading" className="type-h3">
            {t('table')}
          </h2>
          {rps ? (
            <p className="text-sm" data-testid="invitation-rps">
              {tEvents('costShare.rpsNotice')}
            </p>
          ) : (
            <CostShareTable
              rows={view.rows.map((row) => ({
                id: row.party,
                name: row.name,
                role: tEvents(`costShare.role.${row.role}`),
                percent: row.pct ?? 0,
                ...(row.status === null
                  ? {}
                  : { status: tEvents(`costShare.status.${row.status}`) }),
              }))}
              totalMinor={view.estimate.effectiveMinor}
              currency={view.estimate.currency}
              scheme={view.scheme}
              locale={locale}
            />
          )}
        </section>
      )}
    </div>
  );
}
