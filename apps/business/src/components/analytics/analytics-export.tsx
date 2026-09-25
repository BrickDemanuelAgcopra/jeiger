/**
 * The CSV export, drawn only where the API would hand it over (P89 · TASK-089b).
 *
 * `GET …/analytics/export` carries `@Requires('analytics.pro')`, which ships
 * with no plan cell and so refuses at `plan` until an administrator prices it
 * (PRD §12 q714). A download link that answered a 403 would drop somebody on a
 * page of plain text, so the panel asks the same `can()` first — through
 * `GET /me/can`, the resolver `@Requires()` runs — and draws one of three
 * things (PRD §5.3, `gateOutcome`):
 *
 * | decision | panel |
 * |---|---|
 * | allowed | the link |
 * | `plan`, `quota` | a sentence worded by the **step**, never by a plan name |
 * | `flag`, `geo`, `mode`, `role` | nothing — not something the viewer can act on |
 *
 * The export route re-asks at the API, so this is presentation, not the gate.
 */

import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';
import { gateOutcome } from '@jeiger/contracts';

import { Panel } from '@/components/panel';
import { can } from '@/lib/server/can';

export async function AnalyticsExportPanel({
  href,
  upgradeHref,
}: {
  readonly href: string;
  /** Where plans are chosen, when this console has a page for it (a business's Billing). */
  readonly upgradeHref?: string;
}): Promise<React.JSX.Element | null> {
  const [t, decision] = await Promise.all([getTranslations('analytics'), can('analytics.pro')]);
  const outcome = gateOutcome(decision);
  if (outcome === 'hide') return null;

  return (
    <Panel title={t('export.title')} description={t('export.hint')}>
      {outcome === 'allow' ? (
        <Button asChild variant="secondary" size="sm">
          {/* A plain anchor: the answer is a file the browser saves, not a page. */}
          <a href={href} download data-testid="analytics-export">
            {t('export.download')}
          </a>
        </Button>
      ) : (
        <p className="text-sm text-foreground-muted" data-testid="analytics-export-upgrade">
          {!decision.allowed && decision.reason === 'quota'
            ? t('export.quota')
            : upgradeHref === undefined
              ? t('export.groupPlan')
              : t('export.plan')}{' '}
          {upgradeHref === undefined ? null : (
            <a className="text-link underline underline-offset-2" href={upgradeHref}>
              {t('export.cta')}
            </a>
          )}
        </p>
      )}
    </Panel>
  );
}
