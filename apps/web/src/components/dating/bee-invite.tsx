/**
 * The People deck's way into Bee, for a person in the pilot's `bee` arm
 * (TASK-105c · `DATE-7`; ADR-161).
 *
 * Drawn only where `GET /me/dating/bee` answered `offered: true`. The deck
 * stays below it: no document removes the People deck from the pilot, and Bee
 * proposes from the same pool (PRD §12 q1089).
 */

import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';
import { glassPanel } from '@/lib/glass';

export async function BeeInvite({
  complete,
}: {
  /** Whether the questionnaire is complete — then Bee has proposals to show. */
  readonly complete: boolean;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('dating.bee.invite');
  return (
    <aside
      aria-labelledby="bee-invite-heading"
      className={glassPanel('flex flex-col gap-2 p-4')}
      data-testid="bee-invite"
    >
      <h2 id="bee-invite-heading" className="type-h3">
        {t('heading')}
      </h2>
      <p className="type-body-sm">{t('body')}</p>
      <div>
        <Button asChild variant="uv" size="sm">
          <Link href="/dating/bee">{complete ? t('open') : t('start')}</Link>
        </Button>
      </div>
    </aside>
  );
}
