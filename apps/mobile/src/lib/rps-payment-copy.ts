/**
 * The phone's words for "who pays?" after a match (TASK-211b · `RPS-5`, PRD §12
 * q1338).
 *
 * The phone has no message catalogue, so these are the web's own strings
 * (`apps/web/messages/{en,es}.json` `play.payment`), held word for word by
 * `test/p211b-rps-payment.test.tsx`. Unlike the rest of the phone they come in
 * both languages, because TASK-211b asks for the web's en + es: Spanish on a
 * device set to Spanish, English everywhere else — the device-language read
 * `JitsiRoomView` already makes.
 *
 * `{mine}` and `{theirs}` are the web's ICU placeholders, kept so the tables
 * compare equal to the catalogues; `fill` puts the numbers in.
 */

import type { RpsPaymentView } from '@jeiger/contracts';

export interface RpsPaymentCopy {
  readonly result: { readonly title: string; readonly body: string; readonly yes: string };
  readonly choosing: {
    readonly title: string;
    readonly body: string;
    readonly legend: string;
    readonly option: string;
    readonly propose: string;
  };
  readonly split: { readonly title: string; readonly body: string };
  readonly fallback: { readonly title: string; readonly body: string };
  readonly yes: string;
  readonly no: string;
  readonly cancelDate: string;
  readonly sending: string;
  readonly waiting: string;
  readonly reopen: string;
}

export const RPS_PAYMENT_LANGUAGES = ['en', 'es'] as const;
export type RpsPaymentLanguage = (typeof RPS_PAYMENT_LANGUAGES)[number];

export const RPS_PAYMENT_COPY: Readonly<Record<RpsPaymentLanguage, RpsPaymentCopy>> = {
  en: {
    result: {
      title: 'You lost — will you pay for the date?',
      body: 'The match is just for fun, so the result is only a suggestion. Nothing is charged until you confirm.',
      yes: "Yes, I'll pay",
    },
    choosing: {
      title: 'Choose another split',
      body: 'You pay at least half. The other person confirms your split before anything is charged.',
      legend: 'Your share',
      option: 'You pay {mine}% · they pay {theirs}%',
      propose: 'Propose this split',
    },
    split: {
      title: 'A split was proposed',
      body: 'They pay {theirs}% and you pay {mine}%. Nothing is charged until you confirm.',
    },
    fallback: {
      title: 'Confirm an equal split',
      body: "We couldn't run the match, so we suggest splitting the cost equally. Nothing is charged until both of you confirm.",
    },
    yes: 'Yes',
    no: 'No',
    cancelDate: 'Cancel the date',
    sending: 'Sending…',
    waiting: 'Waiting for the other person',
    reopen: 'Answer who pays',
  },
  es: {
    result: {
      title: 'Has perdido. ¿Pagarás la cita?',
      body: 'La partida es solo por diversión, así que el resultado es solo una sugerencia. No se cobra nada hasta que lo confirmes.',
      yes: 'Sí, pago yo',
    },
    choosing: {
      title: 'Elige otro reparto',
      body: 'Pagas al menos la mitad. La otra persona confirma tu reparto antes de que se cobre nada.',
      legend: 'Tu parte',
      option: 'Tú pagas el {mine} % · la otra persona paga el {theirs} %',
      propose: 'Proponer este reparto',
    },
    split: {
      title: 'Te han propuesto un reparto',
      body: 'La otra persona paga el {theirs} % y tú el {mine} %. No se cobra nada hasta que lo confirmes.',
    },
    fallback: {
      title: 'Confirma un reparto a partes iguales',
      body: 'No hemos podido jugar la partida, así que te sugerimos repartir el coste a partes iguales. No se cobra nada hasta que lo confirméis los dos.',
    },
    yes: 'Sí',
    no: 'No',
    cancelDate: 'Cancelar la cita',
    sending: 'Enviando…',
    waiting: 'Esperando a la otra persona',
    reopen: 'Responder quién paga',
  },
};

/** The device's language, as far as these words go: `es` or `en`. */
export function rpsPaymentLanguage(locale?: string): RpsPaymentLanguage {
  let tag = locale;
  if (tag === undefined) {
    try {
      tag = new Intl.DateTimeFormat().resolvedOptions().locale;
    } catch {
      tag = 'en';
    }
  }
  return tag.toLowerCase().split('-')[0] === 'es' ? 'es' : 'en';
}

/** `{mine}` / `{theirs}` → the numbers, exactly as the web's ICU message reads them. */
export function fill(template: string, values: { mine: number; theirs: number }): string {
  return template
    .replaceAll('{mine}', String(values.mine))
    .replaceAll('{theirs}', String(values.theirs));
}

/** What the sheet says for a view that asks something: the web dialog's `copy`. */
export function rpsPaymentWords(
  view: RpsPaymentView,
  copy: RpsPaymentCopy,
): { readonly title: string; readonly body: string; readonly yes: string } {
  const loserPct = view.loserPct ?? 100;
  if (view.stage === 'choosing') {
    return { title: copy.choosing.title, body: copy.choosing.body, yes: copy.yes };
  }
  switch (view.kind) {
    case 'split':
      // The winner reads the loser's split: "they" are the loser.
      return {
        title: copy.split.title,
        body: fill(copy.split.body, { theirs: loserPct, mine: 100 - loserPct }),
        yes: copy.yes,
      };
    case 'fallback':
      return { title: copy.fallback.title, body: copy.fallback.body, yes: copy.yes };
    default:
      return { title: copy.result.title, body: copy.result.body, yes: copy.result.yes };
  }
}
