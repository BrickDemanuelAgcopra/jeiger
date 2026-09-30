/**
 * The AI Receptionist console's vocabulary (P99c · `AIP-1`).
 *
 * The settings reader is held to the contracts write schema it feeds (P85f)
 * **and** to the form that renders the names it reads — rendered, submitted
 * through `new FormData(form)` and compared with the settings it drew, before
 * and after a FAQ row is removed and one added (P98b). A refusal's path lands
 * on the control that was typed, whether zod or the API raised it. The nav
 * label and the Calls tab are held to the seeded notice copy that names them.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RECEPTIONIST_SETTINGS,
  PERMISSIONS,
  RECEPTIONIST_OUTCOMES,
  ReceptionistSettingsWriteSchema,
  permissionsForGrants,
  type ReceptionistCatalogue,
  type ReceptionistSettingsWrite,
} from '@jeiger/contracts';

vi.mock('@/actions/receptionist.actions', () => {
  const idle = vi.fn(async () => undefined);
  return {
    disableReceptionist: idle,
    getReceptionistNumber: idle,
    releaseReceptionistNumber: idle,
    saveReceptionistSettings: idle,
    setCallerBlocked: idle,
  };
});

import messages from '../../messages/en.json';
import esMessages from '../../messages/es.json';
import { ReceptionistSettingsForm } from '@/components/receptionist/receptionist-forms';
import { NAV_NODES, visibleNodes } from '@/lib/nav';
import {
  RECEPTIONIST_PERMISSION,
  RECEPTIONIST_TABS,
  analyticsRangeOf,
  callListHref,
  callPath,
  callQueryOf,
  callerControlFor,
  controlPathOf,
  greetingsFor,
  outcomeRows,
  parseReceptionistSettingsForm,
  receptionistFieldErrorsOf,
  receptionistPath,
  receptionistRefusalOf,
  telHref,
} from '@/lib/receptionist';

const BUSINESS = '44444444-2222-4333-8444-555555555555';
const CALL = '55555555-2222-4333-8444-555555555555';

function formOf(entries: readonly (readonly [string, string])[]): FormData {
  const form = new FormData();
  for (const [name, value] of entries) form.append(name, value);
  return form;
}

const stored: ReceptionistSettingsWrite = {
  ...DEFAULT_RECEPTIONIST_SETTINGS,
  enabled: true,
  agentName: 'Gia',
  languages: ['es-US'],
  greetings: [
    { locale: 'en-US', text: 'Hi, Luigi’s here.' },
    { locale: 'es-US', text: '¡Hola! Luigi’s.' },
  ],
  faq: [
    { question: 'Parking?', answer: 'Free lot behind us.' },
    { question: 'Dogs?', answer: 'On the patio.' },
  ],
  leadQuestions: ['How many guests?'],
  transferNumber: '+14155559999',
  recording: true,
  appointmentUrl: 'https://book.example.com/luigi',
};

const catalogue: ReceptionistCatalogue = {
  languages: [
    { locale: 'en-US', label: 'English' },
    { locale: 'es-US', label: 'Español' },
  ],
  voices: [
    { key: 'warm', label: 'Warm', locales: ['en-US', 'es-US'] },
    { key: 'calm', label: 'Calm', locales: ['en-US'] },
  ],
  spoken: [
    {
      locale: 'en-US',
      greeting: 'Thanks for calling Luigi’s. This is Gia. How can I help you?',
      recordingDisclosure: 'This call may be recorded and transcribed.',
    },
    {
      locale: 'es-US',
      greeting: 'Gracias por llamar a Luigi’s. Habla Gia.',
      recordingDisclosure: 'Esta llamada puede ser grabada.',
    },
  ],
  numbersAvailable: true,
};

/** The form as the settings above draw it. */
const full: readonly (readonly [string, string])[] = [
  ['intent', 'save'],
  ['mode', 'always'],
  ['agentName', 'Gia'],
  ['voice', 'warm'],
  ['locale', 'en-US'],
  ['languages', 'es-US'],
  ['greeting', 'Hi, Luigi’s here.'],
  ['faqCount', '2'],
  ['faq.0.question', 'Parking?'],
  ['faq.0.answer', 'Free lot behind us.'],
  ['faq.1.question', 'Dogs?'],
  ['faq.1.answer', 'On the patio.'],
  ['leadCount', '1'],
  ['leadQuestions.0', 'How many guests?'],
  ['transferNumber', '+1 (415) 555-9999'],
  ['recording', 'on'],
  ['appointmentUrl', 'https://book.example.com/luigi'],
];

describe('the section, its tabs and its node', () => {
  const root = resolve(
    import.meta.dirname,
    '../../src/app/(dashboard)/b/[businessId]/receptionist',
  );

  it('serves every tab and the call page', () => {
    for (const tab of RECEPTIONIST_TABS) {
      expect(existsSync(resolve(root, tab.segment, 'page.tsx')), tab.segment).toBe(true);
    }
    expect(existsSync(resolve(root, 'calls', '[callId]', 'page.tsx'))).toBe(true);
    expect(receptionistPath(BUSINESS)).toBe(`/b/${BUSINESS}/receptionist`);
    expect(callPath(BUSINESS, CALL)).toBe(`/b/${BUSINESS}/receptionist/calls/${CALL}`);
  });

  it('is one node on the permission every P99a route asks, drawn to the roles that hold it', () => {
    const node = NAV_NODES.find((entry) => entry.segment === 'receptionist');
    expect(node).toMatchObject({ permission: RECEPTIONIST_PERMISSION, built: true });
    expect(PERMISSIONS.some((entry) => entry.key === RECEPTIONIST_PERMISSION)).toBe(true);
    const sees = (role: string): boolean =>
      visibleNodes(permissionsForGrants([{ role, scopeId: BUSINESS }])).some(
        (entry) => entry.segment === 'receptionist',
      );
    expect(sees('business.owner')).toBe(true);
    expect(sees('business.restaurant_host')).toBe(true);
    expect(sees('business.billing_only')).toBe(false);
    expect(sees('business.marketing')).toBe(false);
  });

  it('is named where the seeded notice sends the owner (“AI Receptionist ▸ Calls”)', () => {
    const copy = readFileSync(
      resolve(
        import.meta.dirname,
        '../../../api/src/modules/notification/seed/receptionist-copy.ts',
      ),
      'utf8',
    );
    expect(copy).toContain(`${messages.nav.receptionist} ▸ ${messages.receptionist.tabs.calls}`);
  });

  it('labels every outcome in both languages', () => {
    for (const outcome of RECEPTIONIST_OUTCOMES) {
      expect(messages.receptionist.outcomes[outcome], outcome).toBeTruthy();
      expect(esMessages.receptionist.outcomes[outcome], outcome).toBeTruthy();
    }
  });
});

describe('the settings reader', () => {
  it('reads the form the stored settings draw into exactly those settings', () => {
    const parsed = parseReceptionistSettingsForm(formOf(full), stored);
    expect(parsed).toMatchObject({ ok: true, data: ReceptionistSettingsWriteSchema.parse(stored) });
  });

  it('keeps `enabled` where the API has it unless “Save and switch on” was pressed', () => {
    const off = { ...stored, enabled: false };
    const saved = parseReceptionistSettingsForm(formOf(full), off);
    expect(saved.ok && saved.data.enabled).toBe(false);
    const switched = parseReceptionistSettingsForm(
      formOf([['intent', 'switch_on'], ...full.filter(([name]) => name !== 'intent')]),
      off,
    );
    expect(switched.ok && switched.data.enabled).toBe(true);
    // A hand-edited `enabled` field decides nothing.
    const forged = parseReceptionistSettingsForm(formOf([...full, ['enabled', 'true']]), off);
    expect(forged.ok && forged.data.enabled).toBe(false);
  });

  it('carries the greetings it does not show, and drops one whose language was removed', () => {
    expect(greetingsFor(stored.greetings, 'en-US', ['es-US'], 'New hello')).toEqual([
      { locale: 'en-US', text: 'New hello' },
      { locale: 'es-US', text: '¡Hola! Luigi’s.' },
    ]);
    expect(greetingsFor(stored.greetings, 'en-US', [], '  ')).toEqual([]);
    // Spanish made the main language: its stored greeting is the box's now, English's is dropped.
    expect(greetingsFor(stored.greetings, 'es-US', ['en-US'], '¡Hola!')).toEqual([
      { locale: 'es-US', text: '¡Hola!' },
      { locale: 'en-US', text: 'Hi, Luigi’s here.' },
    ]);
  });

  it('never lists the main language among the others, nor one twice', () => {
    const parsed = parseReceptionistSettingsForm(
      formOf([...full, ['languages', 'en-US'], ['languages', 'es-US']]),
      stored,
    );
    expect(parsed.ok && parsed.data.languages).toEqual(['es-US']);
  });

  it('empties are no answer: no transfer number, no link, no row', () => {
    const parsed = parseReceptionistSettingsForm(
      formOf([
        ...full.filter(
          ([name]) =>
            ![
              'transferNumber',
              'appointmentUrl',
              'recording',
              'faq.0.question',
              'faq.0.answer',
            ].includes(name),
        ),
        ['transferNumber', ''],
        ['appointmentUrl', ' '],
      ]),
      stored,
    );
    expect(parsed).toMatchObject({
      ok: true,
      data: {
        transferNumber: null,
        appointmentUrl: null,
        recording: false,
        faq: [{ question: 'Dogs?', answer: 'On the patio.' }],
      },
    });
  });

  it('puts a refusal on the row that was typed, past a skipped empty row', () => {
    const parsed = parseReceptionistSettingsForm(
      formOf([
        ...full.filter(([name]) => !name.startsWith('faq.')),
        ['faq.0.question', ''],
        ['faq.0.answer', ''],
        ['faq.1.question', 'Wifi?'],
        ['faq.1.answer', ''],
      ]),
      stored,
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors.map((error) => error.path)).toEqual(['faq.1.answer']);
  });

  it('refuses after-hours with no number to ring, and a link that is not https', () => {
    const parsed = parseReceptionistSettingsForm(
      formOf([
        ...full.filter(([name]) => !['mode', 'transferNumber', 'appointmentUrl'].includes(name)),
        ['mode', 'after_hours'],
        ['transferNumber', ''],
        ['appointmentUrl', 'http://book.example.com'],
      ]),
      stored,
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors.map((error) => error.path).toSorted()).toEqual([
      'appointmentUrl',
      'transferNumber',
    ]);
  });

  it('maps the API’s own field paths onto the controls', () => {
    const controls = { faq: [0, 2], lead: [1] };
    expect(controlPathOf('languages.0', controls)).toBe('languages');
    expect(controlPathOf('greetings.1.locale', controls)).toBe('greeting');
    expect(controlPathOf('faq.1.answer', controls)).toBe('faq.2.answer');
    expect(controlPathOf('leadQuestions.0', controls)).toBe('leadQuestions.1');
    expect(controlPathOf('voice', controls)).toBe('voice');
    expect(
      receptionistFieldErrorsOf(
        { reason: 'invalid', field: 'voice' },
        'That voice does not speak es-US.',
        controls,
      ),
    ).toEqual([{ path: 'voice', code: 'invalid', message: 'That voice does not speak es-US.' }]);
    expect(receptionistFieldErrorsOf({ reason: 'not_eligible' }, 'no', controls)).toEqual([]);
  });
});

describe('the settings form', () => {
  function renderForm(settings: ReceptionistSettingsWrite = stored): HTMLFormElement {
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ReceptionistSettingsForm
          businessId={BUSINESS}
          settings={settings}
          catalogue={catalogue}
          csrfField={<input type="hidden" name="csrf" value="token" />}
        />
      </NextIntlClientProvider>,
    );
    return screen.getByRole('form', { name: 'Receptionist settings' }) as HTMLFormElement;
  }

  it('reads back exactly the settings it drew', () => {
    const form = renderForm();
    const submitter = screen.getByRole('button', { name: 'Save' });
    const data = new FormData(form, submitter);
    expect(data.get('businessId')).toBe(BUSINESS);
    expect(parseReceptionistSettingsForm(data, stored)).toMatchObject({
      ok: true,
      data: ReceptionistSettingsWriteSchema.parse(stored),
    });
  });

  it('removes and adds FAQ rows without losing or shifting what was typed', () => {
    const form = renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Remove FAQ entry 1' }));
    fireEvent.click(screen.getByTestId('receptionist-faq-add'));
    fireEvent.change(screen.getByLabelText('FAQ question 2', { exact: true }), {
      target: { value: 'Open late?' },
    });
    fireEvent.change(screen.getByLabelText('FAQ answer 2', { exact: true }), {
      target: { value: 'Until 11 on Fridays.' },
    });
    const parsed = parseReceptionistSettingsForm(
      new FormData(form, screen.getByRole('button', { name: 'Save' })),
      stored,
    );
    expect(parsed.ok && parsed.data.faq).toEqual([
      { question: 'Dogs?', answer: 'On the patio.' },
      { question: 'Open late?', answer: 'Until 11 on Fridays.' },
    ]);
  });

  it('offers “Save and switch on” only while it is off, and it travels as the submitter', () => {
    renderForm();
    expect(screen.queryByRole('button', { name: 'Save and switch on' })).toBeNull();
  });

  it('shows the disclosure a caller will hear while recording is ticked', () => {
    renderForm({ ...stored, enabled: false });
    const form = screen.getByRole('form', { name: 'Receptionist settings' }) as HTMLFormElement;
    expect(screen.getByTestId('receptionist-disclosure').textContent).toContain(
      'This call may be recorded and transcribed.',
    );
    fireEvent.click(screen.getByTestId('receptionist-recording'));
    expect(screen.getByTestId('receptionist-disclosure').textContent).not.toContain('recorded and');
    const on = screen.getByRole('button', { name: 'Save and switch on' });
    const parsed = parseReceptionistSettingsForm(new FormData(form, on), {
      ...stored,
      enabled: false,
    });
    expect(parsed).toMatchObject({ ok: true, data: { enabled: true, recording: false } });
  });

  it('names every voice by the languages it speaks, from the catalogue', () => {
    renderForm();
    expect(screen.getByRole('option', { name: 'Calm (English)' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Warm (English, Español)' })).toBeTruthy();
  });
});

describe('the call log', () => {
  it('narrows the address bar to what the API accepts', () => {
    expect(callQueryOf({ outcome: 'message', before: '2026-09-29T10:00:00.000Z' })).toEqual({
      outcome: 'message',
      before: '2026-09-29T10:00:00.000Z',
    });
    expect(callQueryOf({ outcome: 'voicemail', before: 'yesterday' })).toEqual({});
    expect(callQueryOf({ outcome: ['message', 'lead'] })).toEqual({});
    expect(callListHref(BUSINESS, { outcome: 'lead' })).toBe(
      `/b/${BUSINESS}/receptionist/calls?outcome=lead`,
    );
    expect(callListHref(BUSINESS, {})).toBe(`/b/${BUSINESS}/receptionist/calls`);
  });

  it('offers block only where the call carries a number to block by', () => {
    expect(callerControlFor({ callerNumber: '+14155550100', blocked: false })).toBe('block');
    expect(callerControlFor({ callerNumber: '+14155550100', blocked: true })).toBe('unblock');
    expect(callerControlFor({ callerNumber: null, blocked: false })).toBeNull();
    expect(telHref('+14155550100')).toBe('tel:+14155550100');
    expect(telHref('anonymous')).toBeNull();
    expect(telHref(null)).toBeNull();
  });
});

describe('the figures', () => {
  it('offers three ranges and falls back to the API’s thirty days', () => {
    expect(analyticsRangeOf('7')).toBe(7);
    expect(analyticsRangeOf('90')).toBe(90);
    expect(analyticsRangeOf('365')).toBe(30);
    expect(analyticsRangeOf(undefined)).toBe(30);
  });

  it('draws every outcome, and a share of no calls as unmeasured rather than 0 %', () => {
    const zero = Object.fromEntries(RECEPTIONIST_OUTCOMES.map((outcome) => [outcome, 0])) as Record<
      (typeof RECEPTIONIST_OUTCOMES)[number],
      number
    >;
    const none = outcomeRows({ days: 30, calls: 0, minutes: 0, byOutcome: zero });
    expect(none.map((row) => row.outcome)).toEqual([...RECEPTIONIST_OUTCOMES]);
    expect(none.every((row) => row.share === null)).toBe(true);
    const some = outcomeRows({
      days: 7,
      calls: 4,
      minutes: 9,
      byOutcome: { ...zero, message: 3, spam: 1 },
    });
    expect(some.find((row) => row.outcome === 'message')?.share).toBe(0.75);
    expect(some.find((row) => row.outcome === 'lead')?.share).toBe(0);
  });
});

describe('a refusal of a gated write', () => {
  it('is worded by the step that refused, never by a plan, and only for a 403', () => {
    for (const reason of ['plan', 'quota', 'not_eligible']) {
      expect(receptionistRefusalOf(403, reason)).toContain(
        'does not include the AI Receptionist add-on',
      );
      expect(receptionistRefusalOf(403, reason)).toContain('Switching it off');
    }
    expect(receptionistRefusalOf(403, 'flag')).toContain('not open on this platform yet');
    expect(receptionistRefusalOf(403, 'geo')).toContain('not available for this business');
    expect(receptionistRefusalOf(403, undefined)).toBeNull();
    expect(receptionistRefusalOf(403, 'forbidden_elsewhere')).toBeNull();
    expect(receptionistRefusalOf(409, 'plan')).toBeNull();
  });
});
