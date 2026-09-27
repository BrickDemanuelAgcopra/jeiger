/**
 * The heading every dating page opens with, and the two sentences several of
 * them end on (P72).
 */

import { VERIFICATION_DEEP_LINK } from '@jeiger/contracts';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { DatingTabs } from '@/components/dating/dating-tabs';
import { UpgradeNotice } from '@/components/dating/upgrade-notice';
import type { Refused } from '@/lib/server/dating';

export function DatingHeader({
  title,
  intro,
  current,
}: {
  readonly title: string;
  readonly intro?: string;
  readonly current: string;
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h1 className="type-h1">{title}</h1>
        {intro === undefined ? null : <p className="type-body-sm text-foreground-muted">{intro}</p>}
      </div>
      <DatingTabs current={current} />
    </div>
  );
}

/**
 * A section the API refused to read. `mode` is by far the common one (Date Mode
 * off), and it gets a sentence that says where the switch is; every other step
 * is the upgrade notice.
 */
export function RefusedSection({
  refused,
  feature,
}: {
  readonly refused: Refused;
  readonly feature: string;
}): React.JSX.Element {
  const t = useTranslations('dating');
  if (refused.reason === 'mode' && refused.requires === 'photo_verification') {
    // PRD §12 q453: the switch is on; the region wants a verification first.
    return (
      <p
        className="rounded-md border border-border p-4 text-sm"
        data-testid="mode-needs-verification"
      >
        {t('modeNeedsVerification')}{' '}
        <Link href={VERIFICATION_DEEP_LINK} className="underline underline-offset-2">
          {t('modeNeedsVerificationLink')}
        </Link>
      </p>
    );
  }
  if (refused.reason === 'mode') {
    return (
      <p className="rounded-md border border-border p-4 text-sm" data-testid="mode-off">
        {t('modeOff')}{' '}
        <Link href="/settings" className="underline underline-offset-2">
          {t('modeOffLink')}
        </Link>
      </p>
    );
  }
  if (refused.reason === undefined) {
    return <p className="rounded-md border border-border p-4 text-sm">{refused.message}</p>;
  }
  return <UpgradeNotice feature={feature} reason={refused.reason} />;
}
