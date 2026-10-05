/**
 * Monetization ▸ Certified Partner Program's actions and builder (TASK-106f ·
 * `MON-3`): what each action sends and where it lands, that a refusal names
 * its box before any request, and — the round trip — that editing an **open**
 * program sends its frozen criteria back exactly as stored, which is what the
 * service's `criteria_frozen` check compares.
 */

import { render } from '@testing-library/react';
import type { Certification, CertifiedProgram } from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const authorise = vi.fn();
const revalidatePath = vi.fn();
const refresh = vi.fn();
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => revalidatePath(path),
  refresh: () => refresh(),
}));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/actions/guard', () => ({ authorise: (...args: unknown[]) => authorise(...args) }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const actions = await import('@/actions/certified-partners.actions');
const { ApiError } = await import('@/lib/server/api-client');
const { ProgramForm } = await import('@/components/certified-partners/program-form');
const { AuditForm, DecisionControls } = await import('@/components/certified-partners/controls');

const PROGRAM_ID = '22222222-2222-4222-8222-222222222222';
const CATEGORY_ID = '33333333-3333-4333-8333-333333333333';
const CERTIFICATION_ID = '44444444-4444-4444-8444-444444444444';
const JOB_ID = '55555555-5555-4555-8555-555555555555';
const BASE = '/monetization/certified-partner-program';

const OPEN: CertifiedProgram = {
  id: PROGRAM_ID,
  categoryId: CATEGORY_ID,
  name: 'Certified plumbing',
  description: null,
  badgeLabel: 'Certified plumber',
  // A label carrying the line separator: rebuilt from text, it would not compare equal.
  criteria: [
    { key: 'licensed', label: 'Licensed | provincial' },
    { key: 'insured', label: 'Insured' },
  ],
  estimates: [
    {
      key: 'drain',
      label: 'Drain',
      region: 'CA',
      currency: 'CAD',
      lowMinor: 8000,
      highMinor: 15_000,
    },
  ],
  state: 'open',
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

const UNDER_REVIEW: Certification = {
  id: CERTIFICATION_ID,
  programId: PROGRAM_ID,
  programName: OPEN.name,
  badgeLabel: OPEN.badgeLabel,
  businessId: CATEGORY_ID,
  state: 'under_review',
  reason: null,
  appliedAt: '2026-10-02T00:00:00.000Z',
  certifiedAt: null,
  decidedAt: '2026-10-02T00:00:00.000Z',
  billingStatus: 'current',
  audits: [],
};

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue({});
  authorise.mockReset();
  authorise.mockResolvedValue({ ok: true, auth: { token: 'token' } });
  redirect.mockClear();
  revalidatePath.mockClear();
  refresh.mockClear();
});

describe('the program builder', () => {
  it('creates a draft with its lines converted, then opens it', async () => {
    apiFetch.mockResolvedValue({ ...OPEN, state: 'draft' });
    await expect(
      actions.createProgramAction(
        undefined,
        form({
          categoryId: CATEGORY_ID,
          name: 'Certified plumbing',
          badgeLabel: 'Certified plumber',
          description: '',
          criteria: 'licensed | Licensed\ninsured | Insured',
          estimates: 'drain | Drain | ca | cad | 80 | 150.50',
        }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${BASE}/programs/${PROGRAM_ID}?done=created`);
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), 'permission.services.manage');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/admin/certified-programs',
        body: {
          categoryId: CATEGORY_ID,
          name: 'Certified plumbing',
          description: null,
          badgeLabel: 'Certified plumber',
          criteria: [
            { key: 'licensed', label: 'Licensed' },
            { key: 'insured', label: 'Insured' },
          ],
          estimates: [
            {
              key: 'drain',
              label: 'Drain',
              region: 'CA',
              currency: 'CAD',
              lowMinor: 8000,
              highMinor: 15_050,
            },
          ],
        },
      }),
    );
  });

  it('refuses an inverted range and a bad criterion on their lines, before any request', async () => {
    const result = await actions.createProgramAction(
      undefined,
      form({
        categoryId: CATEGORY_ID,
        name: 'X',
        badgeLabel: 'X',
        criteria: 'licensed | Licensed\nNot A Key | Bad',
        estimates: 'drain | Drain | CA | CAD | 150 | 80',
      }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    const errors = result.ok ? [] : result.fieldErrors;
    expect(errors).toContainEqual(
      expect.objectContaining({
        path: 'criteria',
        message: expect.stringMatching(/^Line 2 \(key\):/u),
      }),
    );
    expect(errors).toContainEqual(
      expect.objectContaining({
        path: 'estimates',
        message: 'Line 1 (highMinor): The low end of a range cannot exceed the high end.',
      }),
    );
  });

  it('names an unreadable amount on its line', async () => {
    const result = await actions.createProgramAction(
      undefined,
      form({
        categoryId: CATEGORY_ID,
        name: 'X',
        badgeLabel: 'X',
        criteria: 'licensed | Licensed',
        estimates: 'drain | Drain | CA | CAD | 1,250 | 2000',
      }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
    expect(result.ok ? [] : result.fieldErrors).toEqual([
      expect.objectContaining({ path: 'estimates', message: expect.stringMatching(/^Line 1:/u) }),
    ]);
  });

  it('sends an open program’s frozen criteria back exactly as stored', async () => {
    const { container } = render(<ProgramForm program={OPEN} csrfField={null} />);
    const element = container.querySelector('form');
    if (element === null) throw new Error('no form');
    // The criteria are not a box anybody can type into once the program has opened.
    expect(element.querySelector('textarea[name="criteria"]')).toBeNull();

    const result = await actions.updateProgramAction(undefined, new FormData(element));
    expect(result).toEqual({ ok: true, data: { id: PROGRAM_ID } });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `/admin/certified-programs/${PROGRAM_ID}`,
        body: {
          name: OPEN.name,
          description: null,
          badgeLabel: OPEN.badgeLabel,
          criteria: OPEN.criteria,
          estimates: OPEN.estimates,
        },
      }),
    );
    expect(refresh).toHaveBeenCalled();
  });

  it('shows the service’s frozen refusal as it words it', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(409, {
        code: 'conflict',
        message: 'The criteria are frozen once a program opens.',
        fieldErrors: [],
      }),
    );
    const result = await actions.updateProgramAction(
      undefined,
      form({
        programId: PROGRAM_ID,
        name: 'X',
        badgeLabel: 'X',
        criteria: 'licensed | Licensed',
        estimates: '',
      }),
    );
    expect(result).toEqual(
      expect.objectContaining({
        ok: false,
        message: 'The criteria are frozen once a program opens.',
      }),
    );
  });

  it('opens and closes, landing on the outcome', async () => {
    await expect(
      actions.transitionProgramAction(undefined, form({ programId: PROGRAM_ID, action: 'close' })),
    ).rejects.toThrow(`NEXT_REDIRECT ${BASE}/programs/${PROGRAM_ID}?done=closed`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/admin/certified-programs/${PROGRAM_ID}/status`,
        body: { action: 'close' },
      }),
    );
  });
});

describe('audits and decisions', () => {
  it('records an audit from the form it draws, a result per criterion', async () => {
    const { container } = render(
      <AuditForm certification={UNDER_REVIEW} program={OPEN} csrfField={null} />,
    );
    const element = container.querySelector('form');
    if (element === null) throw new Error('no form');
    const data = new FormData(element);
    // Unanswered: refused on the criterion, nothing sent.
    const refused = await actions.recordAuditAction(undefined, data);
    expect(apiFetch).not.toHaveBeenCalled();
    expect(refused.ok ? [] : refused.fieldErrors.map((error) => error.path)).toEqual([
      'result.licensed',
      'result.insured',
    ]);

    data.set('result.licensed', 'pass');
    data.set('result.insured', 'fail');
    data.set('note.insured', 'expired');
    await expect(actions.recordAuditAction(undefined, data)).rejects.toThrow(
      `NEXT_REDIRECT ${BASE}/applications/${CERTIFICATION_ID}?done=audited`,
    );
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/admin/certifications/${CERTIFICATION_ID}/audits`,
        body: {
          results: [
            { criterionKey: 'licensed', passed: true, note: null },
            { criterionKey: 'insured', passed: false, note: 'expired' },
          ],
          note: null,
        },
      }),
    );
  });

  it('refuses a rejection without a reason on the reason box', async () => {
    const result = await actions.decideCertificationAction(
      undefined,
      form({ certificationId: CERTIFICATION_ID, action: 'reject', reason: ' ' }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
    expect(result.ok ? [] : result.fieldErrors.map((error) => error.path)).toEqual(['reason']);
  });

  it('decides and lands on the outcome', async () => {
    await expect(
      actions.decideCertificationAction(
        undefined,
        form({ certificationId: CERTIFICATION_ID, action: 'suspend', reason: 'Complaints' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${BASE}/applications/${CERTIFICATION_ID}?done=suspended`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ body: { action: 'suspend', reason: 'Complaints' } }),
    );
  });

  it('draws no certify button until the latest audit passed', () => {
    const { container, rerender } = render(
      <DecisionControls certification={UNDER_REVIEW} csrfField={null} />,
    );
    const pressed = (): string[] =>
      [...container.querySelectorAll('button[name="action"]')].map(
        (button) => (button as HTMLButtonElement).value,
      );
    expect(pressed()).toEqual(['reject']);
    expect(container.textContent).toContain('Certify appears once the latest audit');
    rerender(
      <DecisionControls
        certification={{
          ...UNDER_REVIEW,
          audits: [
            {
              id: JOB_ID,
              results: [
                { criterionKey: 'licensed', passed: true, note: null },
                { criterionKey: 'insured', passed: true, note: null },
              ],
              note: null,
              passed: true,
              auditedAt: '2026-10-03T00:00:00.000Z',
            },
          ],
        }}
        csrfField={null}
      />,
    );
    expect(pressed()).toEqual(['certify', 'reject']);
  });
});

describe('the dispute answer', () => {
  it('upholds with the corrected value in the job’s currency, on the finance key', async () => {
    await expect(
      actions.resolveDisputeAction(
        undefined,
        form({
          jobId: JOB_ID,
          outcome: 'upheld',
          currency: 'CAD',
          value: '120.50',
          note: 'Invoice',
        }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT ${BASE}/referral-jobs/${JOB_ID}?done=upheld`);
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), 'permission.finance.manage');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/admin/referral-jobs/${JOB_ID}/resolution`,
        body: { outcome: 'upheld', valueMinor: 12_050, note: 'Invoice' },
      }),
    );
  });

  it('rejects without a value, and refuses an upheld answer without one', async () => {
    await expect(
      actions.resolveDisputeAction(
        undefined,
        form({ jobId: JOB_ID, outcome: 'rejected', currency: 'CAD', value: '99', note: 'Stands' }),
      ),
    ).rejects.toThrow('done=dismissed');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ body: { outcome: 'rejected', valueMinor: null, note: 'Stands' } }),
    );

    apiFetch.mockClear();
    const refused = await actions.resolveDisputeAction(
      undefined,
      form({ jobId: JOB_ID, outcome: 'upheld', currency: 'CAD', value: '', note: 'x' }),
    );
    expect(apiFetch).not.toHaveBeenCalled();
    expect(refused.ok ? [] : refused.fieldErrors.map((error) => error.path)).toEqual([
      'valueMinor',
    ]);
  });
});
