/**
 * `/survey?t=` — the guest experience survey (`REV-3`, feature map §16 row 8;
 * P85d's API, ADR-102 §4).
 *
 * ## Read signed out, because the link is the identity
 *
 * `GET /surveys?t=` is `@Public()` and this page never sends a session. A
 * party of four has one reservation and four opinions, so the person holding
 * the text message is very often not the account that booked — and unlike
 * P53's invitation there is deliberately **no signed-in twin** to redirect to,
 * because there is no account this survey belongs to.
 *
 * ## Reading never spends it, and the three ends are three sentences
 *
 * A forged, malformed or unknown token is the same "not valid" — the API makes
 * them identical so a guesser learns nothing, and so does this. An **expired**
 * link still reads and says when it lapsed, which is the whole reason the read
 * route does not refuse one: somebody who found the message a week later
 * deserves a sentence, not a 404. An answered one thanks them and says when.
 * None of the three is `notFound()`.
 *
 * ## The token is in the address bar, so the page tells the browser about it
 *
 * `referrer: no-referrer` keeps it out of the `Referer` on anything this page
 * links to or loads, and `noindex` keeps it out of a search index. `t` is
 * already in the API's `SENSITIVE_KEYS`, which is the same rule one layer
 * down.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';

import { SurveyForm } from '@/components/surveys/survey-form';
import { csrfToken } from '@/lib/server/csrf';
import { surveyByLink } from '@/lib/server/surveys';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('surveys');
  return {
    title: t('title'),
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default async function SurveyPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [query, t, locale] = await Promise.all([
    searchParams,
    getTranslations('surveys'),
    getLocale(),
  ]);
  const token = typeof query['t'] === 'string' ? query['t'] : undefined;

  const found = await surveyByLink(token);
  if (found.kind !== 'ok') {
    return (
      <Refusal
        state="not_found"
        heading={t('states.not_found.heading')}
        body={t('states.not_found.body')}
      />
    );
  }

  const { view } = found;
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(
    new Date(view.visitedAt),
  );

  if (view.status === 'expired') {
    return (
      <Refusal
        state="expired"
        heading={t('states.expired.heading')}
        body={t('states.expired.body', { business: view.businessName })}
      />
    );
  }

  if (view.status === 'answered') {
    return (
      <Refusal
        state="answered"
        heading={t('states.answered.heading')}
        body={t('states.answered.body', { business: view.businessName })}
      />
    );
  }

  const csrf = await csrfToken();

  return (
    <article className="flex max-w-2xl flex-col gap-6" aria-labelledby="survey-title">
      <header className="flex flex-col gap-2">
        <h1 id="survey-title" className="type-h1">
          {t('heading', { business: view.businessName })}
        </h1>
        <p className="text-sm text-foreground-muted">
          {t('visit', { when, partySize: view.partySize })}
        </p>
        <p className="text-sm text-foreground-muted">{t('intro')}</p>
      </header>

      <SurveyForm
        csrf={csrf}
        token={token ?? ''}
        /*
         * Minted with the page, not inside the sender (P56). A double submit
         * replays the first answer rather than earning a 409 for its own first
         * press; opening the link again is a new decision and a new key.
         */
        idempotencyKey={crypto.randomUUID()}
        template={view.template}
      />
    </article>
  );
}

/** One of the three ends, as a sentence and a way back. */
function Refusal({
  state,
  heading,
  body,
}: {
  readonly state: 'not_found' | 'expired' | 'answered';
  readonly heading: string;
  readonly body: string;
}): React.JSX.Element {
  return (
    <div className="flex max-w-xl flex-col gap-4" data-testid={`survey-${state}`}>
      <h1 className="type-h1">{heading}</h1>
      <p className="text-sm">{body}</p>
      <Link href="/" className="text-sm underline underline-offset-4">
        JEIGER
      </Link>
    </div>
  );
}
