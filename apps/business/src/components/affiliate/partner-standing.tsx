/**
 * A business's standing as an affiliate partner (TASK-106p · `MON-4`): its
 * state and the reason an administrator gave, and the contract in force — the
 * dates and the cookie window a click is given (ADR-164 §2). The rate is not
 * on the contract and is not drawn: it is a `fee_schedule` row only
 * administrators read (`MON-1`).
 */

import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';
import type { BusinessAffiliate } from '@jeiger/contracts';

import { PARTNER_TONES } from '@/lib/affiliate-view';

export async function PartnerStanding({
  partner,
}: {
  readonly partner: NonNullable<BusinessAffiliate['partner']>;
}): Promise<React.JSX.Element> {
  const [t, format] = await Promise.all([getTranslations('affiliate'), getFormatter()]);
  const day = (iso: string): string => format.dateTime(new Date(iso), { dateStyle: 'medium' });
  const contract = partner.contract;
  return (
    <div className="flex flex-col gap-3 text-sm" data-testid="affiliate-standing">
      <div className="flex flex-wrap items-center gap-2">
        <span className="type-label">{partner.name}</span>
        <Badge
          size="sm"
          tone={PARTNER_TONES[partner.state]}
          data-testid="affiliate-state"
          data-state={partner.state}
        >
          {t(`states.${partner.state}`)}
        </Badge>
      </div>
      <p className="text-foreground-muted">{t(`stateHints.${partner.state}`)}</p>
      {partner.stateReason === null ? null : (
        <p data-testid="affiliate-state-reason">
          {t('standing.reason')} {partner.stateReason}
        </p>
      )}
      {contract === null ? (
        <p className="text-foreground-muted" data-testid="affiliate-no-contract">
          {t('standing.noContract')}
        </p>
      ) : (
        <dl className="grid gap-2 sm:grid-cols-3" data-testid="affiliate-contract">
          <div>
            <dt className="text-foreground-muted">{t('standing.window')}</dt>
            <dd data-testid="affiliate-window">
              {t('standing.windowDays', { days: contract.cookieWindowDays })}
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('standing.starts')}</dt>
            <dd>{day(contract.startsAt)}</dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('standing.ends')}</dt>
            <dd>{contract.endsAt === null ? t('standing.noEnd') : day(contract.endsAt)}</dd>
          </div>
        </dl>
      )}
    </div>
  );
}
