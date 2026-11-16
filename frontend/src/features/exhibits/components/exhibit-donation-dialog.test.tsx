// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBackend, json, apiError } from '@/lib/api/test-backend';
import type { ExhibitDonationEstimate } from '../api/exhibits-api';
import { expectNoAxeViolations } from '@/lib/test-axe';
import { ExhibitDonationDialog } from './exhibit-donation-dialog';

const route = 'GET /api/v1/exhibits/12/donation-estimate';
const ready: ExhibitDonationEstimate = {
  status: 'READY',
  amountKrw: 23870,
  quantity: 1,
  vatIncluded: true,
  materialName: '회색 레진',
  finishNames: ['기본 후처리'],
  layerHeightMm: 0.05,
};
const confirm = () =>
  within(screen.getByRole('dialog')).getByRole('button', { name: '기부하기' });
beforeEach(() => {
  fakeBackend({ [route]: () => json(200, ready) });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('기부 안내 시안', () => {
  it('배송지 없이 견적 금액 안내와 두 번째 기부하기 버튼을 제공하고 접수·결제하지 않는다', async () => {
    const calls = fakeBackend({ [route]: () => json(200, ready) });
    localStorage.clear();
    sessionStorage.clear();
    render(<ExhibitDonationDialog number={12} />);
    expect(calls).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: '기부하기' }));
    const dialog = screen.getByRole('dialog', {
      name: '이 작품으로 기부할까요?',
    });
    expect(await within(dialog).findByText('23,870원')).toBeTruthy();
    expect(
      within(dialog).getByText(/회색 레진.*1개.*부가세 포함/),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/견적 사이트/)).toBeNull();
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    expect(within(dialog).queryByText('주소')).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(dialog).getByRole('button', { name: '취소' }),
      ),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: '기부하기' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      route,
    ]);
    expect(calls[0]?.headers.has('Authorization')).toBe(false);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: '기부하기' }),
    );
  });

  it.each(['museum', 'museum-contrast'])(
    '포털로 열린 창도 작품 화면의 %s 테마를 유지하고 취소하면 버튼으로 돌아온다',
    async (theme) => {
      render(
        <div data-theme={theme}>
          <ExhibitDonationDialog number={12} />
        </div>,
      );
      const opener = screen.getByRole('button', { name: '기부하기' });
      opener.focus();
      fireEvent.click(opener);
      expect(screen.getByRole('dialog').getAttribute('data-theme')).toBe(theme);
      fireEvent.click(screen.getByRole('button', { name: '취소' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(document.activeElement).toBe(opener);
    },
  );

  it('안내 확인창의 접근성을 지킨다', async () => {
    render(<ExhibitDonationDialog number={12} />);
    fireEvent.click(screen.getByRole('button', { name: '기부하기' }));
    await screen.findByText('23,870원');
    await expectNoAxeViolations(screen.getByRole('dialog'));
  });

  it('계산 중에는 확인을 막고 분석 중이면 다시 금액을 조회한다', async () => {
    let resolve!: (value: Response) => void;
    let count = 0;
    fakeBackend({
      [route]: () =>
        ++count === 1
          ? new Promise<Response>((done) => {
              resolve = done;
            })
          : json(200, ready),
    });
    render(<ExhibitDonationDialog number={12} />);
    fireEvent.click(screen.getByRole('button', { name: '기부하기' }));
    expect(screen.getByText('기부 금액을 계산하고 있어요.')).toBeTruthy();
    expect(confirm()).toHaveProperty('disabled', true);
    await act(async () => resolve(json(200, { status: 'PREPARING' })));
    expect(confirm()).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: '금액 다시 불러오기' }));
    expect(await screen.findByText('23,870원')).toBeTruthy();
    expect(confirm()).toHaveProperty('disabled', false);
  });

  it.each([
    'MODEL_MISSING',
    'CONDITIONS_UNAVAILABLE',
    'ANALYSIS_REQUIRED',
    'REVIEW_REQUIRED',
  ] as const)(
    '계산할 수 없는 %s 상태에서 임의 금액을 표시하거나 확인을 허용하지 않는다',
    async (reason) => {
      fakeBackend({
        [route]: () => json(200, { status: 'UNAVAILABLE', reason }),
      });
      render(<ExhibitDonationDialog number={12} />);
      fireEvent.click(screen.getByRole('button', { name: '기부하기' }));
      await waitFor(() =>
        expect(screen.queryByText('기부 금액을 계산하고 있어요.')).toBeNull(),
      );
      expect(screen.queryByText(/^0원$/)).toBeNull();
      expect(confirm()).toHaveProperty('disabled', true);
    },
  );

  it('실패하면 재조회하고 닫기 전의 늦은 응답이 새 금액을 덮지 않는다', async () => {
    let resolve!: (value: Response) => void;
    let count = 0;
    fakeBackend({
      [route]: () => {
        count++;
        if (count === 1)
          return new Promise<Response>((done) => {
            resolve = done;
          });
        return count === 2
          ? apiError(503, 'POLICY_UNAVAILABLE')
          : json(200, ready);
      },
    });
    render(<ExhibitDonationDialog number={12} />);
    fireEvent.click(screen.getByRole('button', { name: '기부하기' }));
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '기부하기' }));
    expect(
      await screen.findByText(/기부 금액을 불러오지 못했어요/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '금액 다시 불러오기' }));
    expect(await screen.findByText('23,870원')).toBeTruthy();
    await act(async () => resolve(json(200, { ...ready, amountKrw: 99999 })));
    expect(screen.queryByText('99,999원')).toBeNull();
    expect(screen.getByText('23,870원')).toBeTruthy();
  });
});
