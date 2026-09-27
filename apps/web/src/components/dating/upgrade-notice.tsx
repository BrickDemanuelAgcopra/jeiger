/**
 * What a gated dating control becomes when `can()` says no (P72).
 *
 * The sentence is chosen by the pipeline's **step**, never by a plan name
 * (CLAUDE.md: "plan/region conditionals in client code" are prohibited): `plan`
 * is an upgrade prompt, `flag`/`geo` say the feature is not available here, and
 * `mode` points at Date Mode. `plan` and `quota` link to the consumer plan
 * screen (TASK-094a) — the page, not a plan: which plan lifts the denial is the
 * screen's to show, and a notice that named one would be a plan name in client
 * code.
 */

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { PLANS_PATH } from '@jeiger/contracts';

const REASONS = ['flag', 'geo', 'mode', 'plan', 'role', 'quota'] as const;

export function UpgradeNotice({
  feature,
  reason,
}: {
  /** The thing that is locked, already translated ("Backtrack"). */
  readonly feature: string;
  readonly reason: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('dating.upgrade');
  const key = (REASONS as readonly string[]).includes(reason ?? '') ? (reason as string) : 'other';

  return (
    <p className="type-body-sm text-foreground-muted" data-testid="upgrade-notice">
      {t(key, { feature })}{' '}
      {key === 'mode' ? (
        <Link href="/settings" className="text-foreground underline underline-offset-2">
          {t('modeLink')}
        </Link>
      ) : key === 'plan' || key === 'quota' ? (
        <Link
          href={PLANS_PATH}
          className="text-foreground underline underline-offset-2"
          data-testid="upgrade-link"
        >
          {t('planLink')}
        </Link>
      ) : null}
    </p>
  );
}
