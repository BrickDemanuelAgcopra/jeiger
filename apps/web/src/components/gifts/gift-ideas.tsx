'use client';

/**
 * `AI-1` · feature map §33 — gift suggestions for somebody (P84a's route,
 * drawn here by P84e).
 *
 * ## It is asked for, never read on load
 *
 * `GET /gifts/suggestions` asks a model synchronously, so reading it while
 * rendering a profile would be one vendor call for every visit to that page.
 * The button is what makes the cost a decision somebody made (P83b's rule for
 * a model on a read path).
 *
 * ## What it is grounded in, and what it is not
 *
 * The recipient's **public wishlist** and **public interests** — the two
 * things that are both publicly readable and about what somebody *wants*
 * (PRD §12 q588). With neither, the answer is "no suggestions" rather than a
 * list drawn from what the *sender* likes, which the sender would read as
 * something the platform knows about the recipient.
 *
 * Each suggestion is a real product the API picked by tag from what it
 * offered the model; anything invented was dropped before it left the server.
 * So each one links straight into "Gift this".
 *
 * ## One empty answer for every way the model can fail — and not for a refusal
 *
 * Switched off, no registered prompt, nothing public about the recipient, no
 * candidates, too slow, an unusable completion: all of them render the same
 * sentence, because none is something the viewer could do differently.
 *
 * `can()` saying no is different and is worded by its **step**, never by a
 * plan name (P72): `plan` is something the reader can act on, `flag` and `geo`
 * mean not here. Collapsing those into "no ideas" would tell somebody the
 * platform knows nothing about their friend when what happened is that their
 * account does not carry the capability.
 *
 * Both of those rules — which steps get a sentence, and whether an answer is
 * worth drawing — are `@jeiger/contracts`' `aiDenialStep` and `hasGiftIdeas`
 * since P84f, because `apps/mobile` draws the same panel and a second copy
 * could decide differently.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import { aiDenialStep, hasGiftIdeas } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { giftSuggestions } from '@/actions/gift.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';

export function GiftIdeas({
  csrf,
  recipientUserId,
  recipientName,
}: {
  readonly csrf: string;
  readonly recipientUserId: string;
  readonly recipientName: string;
}): React.JSX.Element {
  const t = useTranslations('gifts.ideas');
  const [result, formAction, pending] = useActionState(giftSuggestions, undefined);
  const answer = result?.ok === true ? result.data : undefined;
  const denied = result?.ok === false ? aiDenialStep(result.code) : undefined;

  return (
    <section
      aria-labelledby="gift-ideas-heading"
      className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
    >
      <h2 id="gift-ideas-heading" className="type-h3">
        {t('heading', { name: recipientName })}
      </h2>

      <form action={formAction} className="flex flex-col gap-2">
        <CsrfField token={csrf} />
        <input type="hidden" name="recipientUserId" value={recipientUserId} />
        {denied === undefined ? <FormError result={result} /> : null}
        <Button type="submit" variant="secondary" loading={pending} className="self-start">
          {t('button')}
        </Button>
      </form>

      {denied === undefined ? null : (
        <output
          data-testid="gift-ideas-denied"
          className="block type-body-sm text-foreground-muted"
        >
          {t(`denied.${denied}`)}
        </output>
      )}

      {answer === undefined ? null : hasGiftIdeas(answer) ? (
        <ul data-testid="gift-ideas" className="flex flex-col gap-2">
          {answer.items.map((item) => (
            <li key={item.productId} className="flex flex-col gap-0.5">
              <a
                href={`/gifts/new?productId=${encodeURIComponent(item.productId)}`}
                className="text-sm underline underline-offset-4"
              >
                {t('giftThis', { product: item.productName })}
              </a>
              <span className="type-caption text-foreground-muted">
                {t('from', { business: item.businessName })} — {item.why}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <output
          data-testid="gift-ideas-unavailable"
          className="block type-body-sm text-foreground-muted"
        >
          {t('unavailable', { name: recipientName })}
        </output>
      )}
    </section>
  );
}
