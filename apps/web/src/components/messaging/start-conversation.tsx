'use client';

import { useActionState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';

import { startConversation } from '@/actions/messaging.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { glassPanel } from '@/lib/glass';

export interface StartConversationProps {
  readonly userId: string;
  readonly name: string;
  readonly csrf: string;
}

/**
 * Open a direct conversation with somebody (`SOC-1`).
 *
 * `POST /conversations` with `kind: 'direct'` returns the **existing** thread
 * when there already is one rather than a second — and costs no allowance for
 * it — so this is safe to submit twice and there is nothing to check first.
 *
 * The first message travels with the request, because opening and saying
 * something is one intention and two requests would leave an empty thread
 * behind whenever the second failed.
 */
export function StartConversation({
  userId,
  name,
  csrf,
}: StartConversationProps): React.JSX.Element {
  const t = useTranslations('messages.start');
  const router = useRouter();

  const [result, formAction, pending] = useActionState(
    async (previous: Awaited<ReturnType<typeof startConversation>> | undefined, form: FormData) => {
      const outcome = await startConversation(previous, form);
      // Straight into the thread on success: the message has been sent, and a
      // list that silently gained a row would not say so.
      if (outcome.ok) router.push(`/messages/${outcome.data.id}`);
      return outcome;
    },
    undefined,
  );

  return (
    <form
      action={formAction}
      className={glassPanel('flex flex-col gap-3 p-4')}
      aria-labelledby="start-conversation-heading"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="kind" value="direct" />
      <input type="hidden" name="participantIds" value={userId} />

      <h2 id="start-conversation-heading" className="type-h3">
        {t('heading', { name })}
      </h2>

      <Input name="body" label={t('firstMessage')} autoComplete="off" required />

      <FormError result={result} />

      <Button type="submit" disabled={pending} className="self-start">
        {pending ? t('sending') : t('send')}
      </Button>
    </form>
  );
}
