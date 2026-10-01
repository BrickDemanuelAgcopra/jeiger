/**
 * The segment builder and the composer's saved-segment audience, rendered
 * (P100k · TASK-100k). The builder draws a fieldset only for the rules its
 * subject answers, asks the live count only once a ticked rule is finished —
 * with the boxes the form itself would post — and the composer offers a saved
 * segment only when the page handed it the list (`broadcast_segments` on).
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const countSegmentDraftAction = vi.fn();
const countSavedSegmentAction = vi.fn();
const saveSegmentAction = vi.fn();
vi.mock('@/actions/segment.actions', () => ({
  countSegmentDraftAction: (form: FormData) => countSegmentDraftAction(form),
  countSavedSegmentAction: (form: FormData) => countSavedSegmentAction(form),
  saveSegmentAction: (previous: unknown, form: FormData) => saveSegmentAction(previous, form),
  deleteSegmentAction: async () => ({ ok: false, message: 'x', fieldErrors: [] }),
}));
vi.mock('@/actions/broadcast.actions', () => ({
  sendGroupBroadcastAction: async () => undefined,
  sendNetworkBroadcastAction: async () => undefined,
}));

import messages from '../../messages/en.json';
import { BroadcastComposer } from '@/components/groups/broadcast-composer';
import { SegmentBuilder } from '@/components/segments/segment-builder';

const GROUP = '44444444-2222-4333-8444-666666666666';
const NETWORK = '11111111-2222-4333-8444-555555555555';
const SEGMENT = '66666666-6666-4666-8666-666666666666';

const choices = {
  groups: [{ key: GROUP, label: 'Canal Walkers' }],
  events: [],
  interests: [{ key: 'hiking', label: 'Hiking' }],
};

function inIntl(node: React.ReactNode): React.ReactNode {
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      {node}
    </NextIntlClientProvider>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  countSegmentDraftAction.mockReset();
  countSavedSegmentAction.mockReset();
  saveSegmentAction.mockReset();
  saveSegmentAction.mockResolvedValue({
    ok: false,
    message: 'Check the segment before saving it.',
    fieldErrors: [{ path: 'rule.attended', code: 'invalid', message: 'Give a number of days.' }],
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the builder', () => {
  it('draws the network-only rule for a network and not for a group', () => {
    const { unmount } = render(
      inIntl(
        <SegmentBuilder
          subject={{ type: 'group', id: GROUP }}
          csrfField={null}
          choices={choices}
          locale="en"
        />,
      ),
    );
    expect(screen.queryByTestId('segment-rule-group')).toBeNull();
    expect(screen.getByTestId('segment-rule-topics')).toBeTruthy();
    unmount();

    render(
      inIntl(
        <SegmentBuilder
          subject={{ type: 'network', id: NETWORK }}
          csrfField={null}
          choices={choices}
          locale="en"
        />,
      ),
    );
    expect(screen.getByTestId('segment-rule-group')).toBeTruthy();
  });

  it('asks the live count once a ticked rule is finished, with the boxes the form posts', async () => {
    countSegmentDraftAction.mockResolvedValue({ ok: true, data: { count: 4, population: 12 } });
    render(
      inIntl(
        <SegmentBuilder
          subject={{ type: 'network', id: NETWORK }}
          csrfField={null}
          choices={choices}
          locale="en"
        />,
      ),
    );

    // Ticked but unfinished: no group picked, so nothing is asked.
    fireEvent.click(screen.getByTestId('segment-use-group'));
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(countSegmentDraftAction).not.toHaveBeenCalled();
    expect(screen.getByTestId('segment-count').textContent).toMatch(/Tick a rule/u);

    fireEvent.click(screen.getByLabelText('Canal Walkers'));
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(countSegmentDraftAction).toHaveBeenCalledTimes(1);
    const posted = countSegmentDraftAction.mock.calls[0]?.[0] as FormData;
    expect(posted.get('networkId')).toBe(NETWORK);
    expect(posted.getAll('ruleKinds')).toEqual(['group']);
    expect(posted.getAll('groupIds')).toEqual([GROUP]);
    expect(screen.getByTestId('segment-count').textContent).toBe('Matches 4 members of 12 now.');
  });

  it('keeps every ticked rule ticked after a refused save, so the next save posts them', async () => {
    countSegmentDraftAction.mockResolvedValue({ ok: true, data: { count: 1, population: 3 } });
    render(
      inIntl(
        <SegmentBuilder
          subject={{ type: 'group', id: GROUP }}
          csrfField={null}
          choices={choices}
          locale="en"
        />,
      ),
    );
    fireEvent.change(screen.getByTestId('segment-name'), { target: { value: 'Regulars' } });
    fireEvent.click(screen.getByTestId('segment-use-joined_within'));
    fireEvent.click(screen.getByTestId('segment-use-attended'));
    fireEvent.change(screen.getByTestId('segment-attended-days'), { target: { value: '' } });

    fireEvent.submit(screen.getByTestId('segment-builder'));
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(saveSegmentAction).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('segment-rule-attended').textContent).toContain(
      'Give a number of days.',
    );
    // React's post-action reset would untick these in the DOM while state kept them.
    expect((screen.getByTestId('segment-use-joined_within') as HTMLInputElement).checked).toBe(
      true,
    );
    expect((screen.getByTestId('segment-use-attended') as HTMLInputElement).checked).toBe(true);

    fireEvent.submit(screen.getByTestId('segment-builder'));
    await act(async () => vi.advanceTimersByTimeAsync(50));
    const second = saveSegmentAction.mock.calls[1]?.[1] as FormData;
    expect(second.getAll('ruleKinds')).toEqual(['joined_within', 'attended']);
  });

  it('opens a saved segment with its rules ticked and its name filled', () => {
    render(
      inIntl(
        <SegmentBuilder
          subject={{ type: 'group', id: GROUP }}
          csrfField={null}
          choices={choices}
          locale="en"
          segment={{
            id: SEGMENT,
            subjectType: 'group',
            subjectId: GROUP,
            name: 'Hikers',
            rules: [{ kind: 'topics', interests: ['hiking', 'retired-key'] }],
            createdAt: '2026-10-01T10:00:00.000Z',
            updatedAt: '2026-10-01T10:00:00.000Z',
          }}
        />,
      ),
    );
    expect((screen.getByTestId('segment-name') as HTMLInputElement).value).toBe('Hikers');
    expect((screen.getByTestId('segment-use-topics') as HTMLInputElement).checked).toBe(true);
    // A saved value no longer catalogued is still drawn, ticked, so a resave keeps it.
    const stale = screen.getByLabelText(/An interest no longer catalogued \(retired-key\)/u);
    expect((stale as HTMLInputElement).checked).toBe(true);
  });
});

describe('the composer', () => {
  const rules = {
    open: true,
    titleMaxLength: 120,
    bodyMaxLength: 2000,
    subjectLimit: { max: 3, windowHours: 24 },
    senderLimit: { max: 10, windowHours: 24 },
  };

  it('offers a saved segment only when handed the list, and counts the one picked', async () => {
    const { unmount } = render(
      inIntl(
        <BroadcastComposer
          subject={{ type: 'network', id: NETWORK }}
          csrfField={null}
          rules={rules}
          memberCount={9}
        />,
      ),
    );
    expect(screen.queryByTestId('broadcast-audience-segment')).toBeNull();
    unmount();

    countSavedSegmentAction.mockResolvedValue({ ok: true, data: { count: 3, population: 9 } });
    render(
      inIntl(
        <BroadcastComposer
          subject={{ type: 'network', id: NETWORK }}
          csrfField={null}
          rules={rules}
          memberCount={9}
          segments={[{ id: SEGMENT, name: 'Hikers' }]}
        />,
      ),
    );
    expect(screen.queryByTestId('broadcast-audience-custom')).toBeNull();
    fireEvent.click(screen.getByTestId('broadcast-audience-segment'));
    expect((screen.getByTestId('broadcast-send') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByTestId('broadcast-segment'), { target: { value: SEGMENT } });
    await act(async () => vi.advanceTimersByTimeAsync(10));
    const posted = countSavedSegmentAction.mock.calls[0]?.[0] as FormData;
    expect(posted.get('networkId')).toBe(NETWORK);
    expect(posted.get('segmentId')).toBe(SEGMENT);
    expect(screen.getByTestId('broadcast-count-segment').textContent).toBe('3 people');
    expect((screen.getByTestId('broadcast-send') as HTMLButtonElement).disabled).toBe(false);
  });
});
