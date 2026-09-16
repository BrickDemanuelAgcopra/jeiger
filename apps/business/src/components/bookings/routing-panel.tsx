/**
 * How venue requests and theme notices reach this inbox (`INB-1`, feature map
 * §24; P54).
 *
 * ## Read-only, and that is the requirement rather than a shortcut
 *
 * Feature map §24 puts "Routing rules" in the **Super Admin** column, and no
 * PRD or PDD row gives a business editable ones. Inventing a per-business rule
 * engine would be inventing a requirement — so this explains the routing
 * actually in force and says who can change it. PRD §12 q317 carries whether it
 * should ever be editable here.
 *
 * Every figure is *resolved*, not restated: the trigger comes from
 * `venue.request_on_send` through the config ladder and the two holder counts
 * are `RbacService` answering the same question the guards ask. A panel that
 * hard-coded "requests arrive when the event is confirmed" would be a panel
 * that quietly lies the day an administrator flips the key.
 *
 * ## Why two permissions are named
 *
 * Because they are genuinely different people (PRD §12 q231): a Restaurant Host
 * answers requests from the Bookings calendar without being on the thread, and
 * a Customer Service account reads the thread without being able to answer. A
 * venue whose "answered by" count is zero cannot act on anything — which is
 * exactly the thing worth seeing on this panel.
 */

import { getTranslations } from 'next-intl/server';
import type { VenueRouting } from '@jeiger/contracts';

export async function RoutingPanel({
  routing,
}: {
  readonly routing: VenueRouting;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('bookings.routing');

  return (
    <div className="space-y-4" data-testid="routing-panel">
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[minmax(0,14rem)_1fr]">
        <Row label={t('trigger')}>
          <span data-testid="routing-trigger">{t(`triggers.${routing.requestTrigger}`)}</span>
          <span className="block text-xs text-foreground-muted">
            {t('triggerKey', { key: 'venue.request_on_send' })}
          </span>
        </Row>

        <Row label={t('lands')}>
          <ul className="space-y-1">
            {routing.subjects.map((subject) => (
              <li key={subject.subjectType}>
                {t(`subjects.${subject.subjectType}`)}
                {' — '}
                {subject.decidable ? t('decidable') : t('notDecidable')}
              </li>
            ))}
          </ul>
        </Row>

        <Row label={t('seenBy')}>
          <span data-testid="routing-thread-holders">
            {t('holders', { count: routing.threadHolders, permission: routing.threadPermission })}
          </span>
        </Row>

        <Row label={t('answeredBy')}>
          <span data-testid="routing-decision-holders">
            {t('holders', {
              count: routing.decisionHolders,
              permission: routing.decisionPermission,
            })}
          </span>
          {routing.decisionHolders === 0 ? (
            <span className="block text-xs text-warning">{t('nobodyCanAnswer')}</span>
          ) : null}
        </Row>

        <Row label={t('venue')}>
          {routing.venueCapable
            ? routing.capacity === null
              ? t('capableNoCapacity')
              : t('capableWithCapacity', { capacity: routing.capacity })
            : t('notCapable')}
        </Row>
      </dl>

      <p className="text-sm text-foreground-muted">{t('platformWide')}</p>
    </div>
  );
}

function Row({
  label,
  children,
}: {
  readonly label: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <>
      <dt className="type-label text-foreground-muted">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </>
  );
}
