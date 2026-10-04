/**
 * `/dating/bee` — Dates powered by Bee (TASK-105c · `DATE-7`; feature map §15
 * "Dates powered by Bee (AI assistant, questionnaire, no-swipe matching,
 * invite-only pilot)"; ADR-161).
 *
 * ## Who sees it is the API's answer
 *
 * `GET /me/dating/bee` says `offered: false` to everybody outside the pilot —
 * not invited, the wrong country, the flag off, the People-deck arm of the
 * `bee_pilot` experiment or no experiment running (q1083) — and nothing else,
 * so this page says the pilot is not open to them and draws no question. The
 * read records the person's `bee_pilot` exposure itself (ADR-161 §2).
 *
 * ## Onboarding, then the questionnaire, then the proposals
 *
 * What Bee is and what it shares comes first; then the questionnaire; and
 * once every required question is answered, the proposals. The first
 * proposals read of a UTC day **draws** that day's set (q1086), so it is asked
 * only when the questionnaire is complete — an incomplete one would spend
 * nothing, but would say so twice.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import type { BeeProposal } from '@jeiger/contracts';

import { BeeProposalActions } from '@/components/dating/bee-proposal-card';
import { BeeQuestionnaire } from '@/components/dating/bee-questionnaire';
import { DatingHeader, RefusedSection } from '@/components/dating/dating-header';
import { PersonCardView } from '@/components/dating/person-card-view';
import type { PersonCard } from '@/lib/dating-view';
import { beeWhyOf, type BeeWhy } from '@/lib/bee-view';
import { csrfToken } from '@/lib/server/csrf';
import { beeHome, beeProposals, isRefused, personCards } from '@/lib/server/dating';
import { photoSafetyByKey } from '@/lib/server/photo-safety';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('dating.bee');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function BeePage(): Promise<React.JSX.Element> {
  const [t, signedIn, csrf, locale] = await Promise.all([
    getTranslations('dating.bee'),
    hasSessionCookie(),
    csrfToken(),
    getLocale(),
  ]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent('/dating/bee')}`);

  const home = await beeHome();
  const header = <DatingHeader title={t('title')} intro={t('intro')} current="/dating/bee" />;

  if (home === null || isRefused(home)) {
    return (
      <>
        {header}
        {home === null ? (
          <p className="text-sm">{t('unavailable')}</p>
        ) : (
          <RefusedSection refused={home} feature={t('title')} />
        )}
      </>
    );
  }

  if (!home.offered) {
    return (
      <>
        {header}
        <p className="rounded-md border border-border p-4 text-sm" data-testid="bee-not-offered">
          {t('notOffered')}{' '}
          <Link href="/dating" className="underline underline-offset-2">
            {t('backToPeople')}
          </Link>
        </p>
      </>
    );
  }

  return (
    <>
      {header}

      <section aria-labelledby="bee-how" className="flex flex-col gap-2" data-testid="bee-how">
        <h2 id="bee-how" className="type-h3">
          {t('how.heading')}
        </h2>
        <ul className="flex list-disc flex-col gap-1 pl-5 type-body-sm">
          <li>{t('how.answers')}</li>
          <li>{t('how.daily')}</li>
          <li>{t('how.mutual')}</li>
          <li>{t('how.private')}</li>
        </ul>
      </section>

      <section aria-labelledby="bee-answers" className="flex flex-col gap-3">
        <h2 id="bee-answers" className="type-h3">
          {t('questionnaire.heading')}
        </h2>
        <p className="type-body-sm" data-testid="bee-complete" data-complete={home.complete}>
          {home.questions.length === 0
            ? t('questionnaire.none')
            : home.complete
              ? t('questionnaire.complete')
              : t('questionnaire.incomplete')}
        </p>
        {home.questions.length === 0 ? null : (
          <BeeQuestionnaire
            questions={home.questions}
            answers={home.answers}
            csrf={csrf}
            locale={locale}
          />
        )}
      </section>

      {home.complete ? <BeeProposalsSection csrf={csrf} /> : null}
    </>
  );
}

async function BeeProposalsSection({
  csrf,
}: {
  readonly csrf: string;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('dating.bee.proposals');
  const page = await beeProposals();

  const heading = (
    <h2 id="bee-proposals" className="type-h3">
      {t('heading')}
    </h2>
  );
  if (page === null || isRefused(page)) {
    return (
      <section aria-labelledby="bee-proposals" className="flex flex-col gap-3">
        {heading}
        {page === null ? (
          <p className="text-sm">{t('none')}</p>
        ) : (
          <RefusedSection refused={page} feature={t('heading')} />
        )}
      </section>
    );
  }

  const cards = await personCards(page.items.map((item) => ({ userId: item.counterpartId })));
  const byId = new Map(cards.map((card) => [card.userId, card]));
  const photoSafety = await photoSafetyByKey(
    cards.flatMap((card) =>
      card.photo === null
        ? []
        : [
            {
              key: card.userId,
              mediaId: card.photo.mediaId,
              sensitive: card.photo.sensitive,
              ownerUserId: card.userId,
            },
          ],
    ),
  );

  return (
    <section aria-labelledby="bee-proposals" className="flex flex-col gap-3">
      {heading}
      {page.reason === null ? null : (
        <p className="type-body-sm" data-testid="bee-proposals-reason">
          {t(`reason.${page.reason}`)}
        </p>
      )}
      {page.items.length === 0 ? (
        page.reason === null ? (
          <p className="rounded-md border border-border p-4 text-sm" data-testid="bee-no-proposals">
            {t('none')}
          </p>
        ) : null
      ) : (
        <ul className="flex flex-col gap-4" aria-label={t('listLabel')}>
          {page.items.map((proposal) => (
            <li key={proposal.id} data-testid="bee-proposal" data-proposal-id={proposal.id}>
              <ProposalCard
                proposal={proposal}
                person={byId.get(proposal.counterpartId) ?? null}
                photoSafety={photoSafety.get(proposal.counterpartId)}
                csrf={csrf}
                someone={t('someone')}
                why={whyText(beeWhyOf(proposal), t)}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The sentence for why Bee chose somebody (`beeWhyOf`), or none. */
function whyText(
  why: BeeWhy,
  t: Awaited<ReturnType<typeof getTranslations<'dating.bee.proposals'>>>,
): string | null {
  if (why === null) return null;
  return why.kind === 'model' ? t('why', { reason: why.reason }) : t('byAnswers');
}

function ProposalCard({
  proposal,
  person,
  photoSafety,
  csrf,
  someone,
  why,
}: {
  readonly proposal: BeeProposal;
  readonly person: PersonCard | null;
  readonly photoSafety: Parameters<typeof PersonCardView>[0]['photoSafety'];
  readonly csrf: string;
  readonly someone: string;
  readonly why: string | null;
}): React.JSX.Element {
  const name = person?.name ?? someone;
  const body = (
    <>
      {why === null ? null : (
        <p className="type-body-sm" data-testid="bee-why">
          {why}
        </p>
      )}
      <BeeProposalActions proposal={proposal} name={name} csrf={csrf} />
    </>
  );
  return person === null ? (
    <article className="flex flex-col gap-3 rounded-2xl border border-border p-4" aria-label={name}>
      <h3 className="type-h3">{name}</h3>
      {body}
    </article>
  ) : (
    <PersonCardView person={person} headingLevel="h3" photoSafety={photoSafety}>
      {body}
    </PersonCardView>
  );
}
