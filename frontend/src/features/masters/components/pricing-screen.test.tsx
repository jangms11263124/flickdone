// @vitest-environment jsdom
import { Component, type ReactNode } from 'react';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  fakeBackend,
  json,
  type BackendCall,
} from '@/lib/api/test-backend';
import type { Policy, Settings } from '../api/masters-api';
import { samplePolicy } from '../test/sample-policy';
import { PricingScreen } from './pricing-screen';

const POLICY = 'GET /api/v1/admin/policy';
const SETTING = (key: string) => `PATCH /api/v1/admin/settings/${key}`;
const NEXT_VERSION = '2026-11-04T07:00:00.000Z'; // 한국 시간 2026-11-04 16:00

/** 저장 뒤 서버가 돌려주는 새 정책 (설정 일부만 바뀜) */
const savedWith = (settings: Partial<Settings>): Policy => ({
  ...samplePolicy,
  version: NEXT_VERSION,
  settings: { ...samplePolicy.settings, ...settings },
});

const withHolidays: Policy = {
  ...samplePolicy,
  settings: {
    ...samplePolicy.settings,
    CALENDAR: { holidays: ['2026-12-25', '2026-10-09'] },
  },
};

const signIn = (role: 'ADMIN' | 'OPERATOR') =>
  useSessionStore.setState({
    status: 'authenticated',
    user: {
      publicId: 'usr_1',
      email: 'staff@example.com',
      role,
      name: '담당자',
      phone: null,
    },
  });
const bodyOf = (calls: BackendCall[], key: string) =>
  calls.find((call) => `${call.method} ${call.path}` === key)?.body;
const countOf = (calls: BackendCall[], key: string) =>
  calls.filter((call) => `${call.method} ${call.path}` === key).length;
const change = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } });

beforeEach(() => {
  setAccessToken('test-token');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openScreen(role: 'ADMIN' | 'OPERATOR' = 'ADMIN') {
  signIn(role);
  render(<PricingScreen />);
  return screen.findByRole('region', { name: '견적 단가 · 판매 조건' });
}

async function openDialog(name: string) {
  await openScreen();
  fireEvent.click(screen.getByRole('button', { name }));
  return screen.findByRole('dialog', { name });
}

describe('단가 정책 화면 조회', () => {
  it('현재 정책의 단가 · 판매 조건, 이력 보정, 휴일을 묶음별로 보여 준다', async () => {
    fakeBackend({ [POLICY]: () => json(200, withHolidays) });
    signIn('ADMIN');
    render(<PricingScreen />);
    expect(screen.getByRole('status').textContent).toContain('불러오는 중');

    const pricing = await screen.findByRole('region', {
      name: '견적 단가 · 판매 조건',
    });
    expect(pricing.textContent).toContain('마진율30%');
    expect(pricing.textContent).toContain('부가세율10%');
    expect(pricing.textContent).toContain('20,000원');
    expect(pricing.textContent).toContain('견적 유효기간7일');
    expect(pricing.textContent).toContain('기본 납기5영업일');
    expect(pricing.textContent).toContain('동시 적재 간격3mm');
    expect(pricing.textContent).toContain('기본 장비Form 4');
    expect(pricing.textContent).toContain('1개 이상 · 할인 없음');

    const rag = screen.getByRole('region', { name: '이력 보정' });
    expect(rag.textContent).toContain('참고할 이력 수5건');
    expect(rag.textContent).toContain('보정 계수 하한0.5');
    expect(rag.textContent).toContain('보정 계수 상한2');

    // 휴일은 날짜순으로 보인다
    const holidays = within(
      screen.getByRole('list', { name: '등록된 휴일' }),
    ).getAllByRole('listitem');
    expect(holidays.map((li) => li.textContent)).toEqual([
      '2026-10-09',
      '2026-12-25',
    ]);
    expect(
      screen.getByRole('heading', { level: 1 }).parentElement?.textContent,
    ).toContain('정책 버전 2026-10-21 14:12');
  });

  it('수량 할인 구간은 할인율로 보여 준다', async () => {
    const discounted: Policy = {
      ...samplePolicy,
      settings: {
        ...samplePolicy.settings,
        PRICING: {
          ...samplePolicy.settings.PRICING,
          quantity_discounts: [
            { min_qty: 30, rate: 0.9 },
            { min_qty: 10, rate: 0.95 },
          ],
        },
      },
    };
    fakeBackend({ [POLICY]: () => json(200, discounted) });
    const pricing = await openScreen();
    expect(pricing.textContent).toContain(
      '10개 이상 · 5% 할인30개 이상 · 10% 할인',
    );
  });

  it('운영자는 조회만 할 수 있고 수정 버튼이 없다', async () => {
    fakeBackend({ [POLICY]: () => json(200, samplePolicy) });
    await openScreen('OPERATOR');
    expect(screen.getByText(/조회만 할 수 있어요/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /수정/ })).toBeNull();
  });

  it('불러오기에 실패하면 안내와 다시 시도를 보여 주고, 정책이 없으면(404) 그 안내를 보여 준다', async () => {
    let attempts = 0;
    const calls = fakeBackend({
      [POLICY]: () =>
        ++attempts === 1
          ? apiError(500, 'INTERNAL_ERROR')
          : json(200, samplePolicy),
    });
    signIn('ADMIN');
    render(<PricingScreen />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('불러오지 못했어요');
    fireEvent.click(within(alert).getByRole('button', { name: '다시 시도' }));
    await screen.findByRole('region', { name: '이력 보정' });
    expect(countOf(calls, POLICY)).toBe(2);

    cleanup();
    fakeBackend({ [POLICY]: () => apiError(404, 'NOT_FOUND') });
    render(<PricingScreen />);
    expect((await screen.findByRole('alert')).textContent).toContain(
      '아직 등록된 정책이 없어요',
    );
  });

  it('권한 오류(403)는 화면에서 삼키지 않고 백오피스 오류 화면으로 넘긴다', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fakeBackend({ [POLICY]: () => apiError(403, 'FORBIDDEN') });
    class Boundary extends Component<
      { children: ReactNode },
      { error: Error | null }
    > {
      state = { error: null as Error | null };
      static getDerivedStateFromError(error: Error) {
        return { error };
      }
      render() {
        return this.state.error ? (
          <p>경계가 받음: {this.state.error.name}</p>
        ) : (
          this.props.children
        );
      }
    }
    signIn('ADMIN');
    render(
      <Boundary>
        <PricingScreen />
      </Boundary>,
    );
    expect(await screen.findByText(/경계가 받음: ApiError/)).toBeTruthy();
  });
});

describe('견적 단가 · 판매 조건 수정', () => {
  const NAME = '견적 단가 · 판매 조건 수정';
  const unchanged = samplePolicy.settings.PRICING;

  it('바꾼 칸만 안내하고 값 전체를 baseVersion · 변경 사유와 함께 보낸 뒤 새 정책 버전을 반영한다', async () => {
    const saved = { ...unchanged, margin_rate: 0.35 };
    const calls = fakeBackend({
      [POLICY]: () => json(200, samplePolicy),
      [SETTING('PRICING')]: () => json(200, savedWith({ PRICING: saved })),
    });
    const dialog = await openDialog(NAME);

    const save = within(dialog).getByRole('button', { name: '저장' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(within(dialog).getByText('아직 바꾼 내용이 없어요.')).toBeTruthy();

    // 서버 비율 0.3이 퍼센트(30)로 보인다
    const margin = within(dialog).getByLabelText('마진율 (%)');
    expect((margin as HTMLInputElement).value).toBe('30');
    change(margin, '35');
    change(within(dialog).getByLabelText('변경 사유 (선택)'), '마진 조정');
    expect(within(dialog).getByText('바꾼 항목 1개: 마진율')).toBeTruthy();
    fireEvent.click(save);

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // 고치지 않은 칸도 현재 값 그대로 담긴다 (설정은 값 전체를 교체한다)
    expect(bodyOf(calls, SETTING('PRICING'))).toEqual({
      baseVersion: samplePolicy.version,
      changeNote: '마진 조정',
      value: saved,
    });
    expect(screen.getByRole('status').textContent).toContain(
      '견적 단가 · 판매 조건을 수정했어요. 정책 버전 2026-11-04 16:00으로 저장했고 바로 견적에 반영돼요.',
    );
    expect(
      screen.getByRole('region', { name: '견적 단가 · 판매 조건' }).textContent,
    ).toContain('마진율35%');
  });

  it('수량 할인 구간을 추가하면 할인율을 서버 비율로 바꿔 보낸다', async () => {
    const calls = fakeBackend({
      [POLICY]: () => json(200, samplePolicy),
      [SETTING('PRICING')]: () => json(200, savedWith({})),
    });
    const dialog = await openDialog(NAME);
    fireEvent.click(within(dialog).getByRole('button', { name: '구간 추가' }));
    change(within(dialog).getByLabelText('2번째 구간 최소 수량 (개)'), '10');
    change(within(dialog).getByLabelText('2번째 구간 할인율 (%)'), '5');
    expect(within(dialog).getByText('바꾼 항목 1개: 수량 할인')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodyOf(calls, SETTING('PRICING'))).toMatchObject({
      value: {
        quantity_discounts: [
          { min_qty: 1, rate: 1 },
          { min_qty: 10, rate: 0.95 },
        ],
      },
    });
  });

  it('구간을 지우면 할인 구간이 없는 값으로 저장할 수 있다', async () => {
    const calls = fakeBackend({
      [POLICY]: () => json(200, samplePolicy),
      [SETTING('PRICING')]: () => json(200, savedWith({})),
    });
    const dialog = await openDialog(NAME);
    fireEvent.click(
      within(dialog).getByRole('button', { name: '1번째 구간 삭제' }),
    );
    expect(within(dialog).getByText('할인 구간이 없어요.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodyOf(calls, SETTING('PRICING'))).toMatchObject({
      value: { quantity_discounts: [] },
    });
  });

  it('범위를 넘는 입력은 서버로 보내지 않고 칸마다 오류를 보여 준 뒤 첫 오류 칸에 포커스한다', async () => {
    const calls = fakeBackend({ [POLICY]: () => json(200, samplePolicy) });
    const dialog = await openDialog(NAME);
    change(within(dialog).getByLabelText('부가세율 (%)'), '101');
    change(within(dialog).getByLabelText('마진율 (%)'), '1001');
    change(within(dialog).getByLabelText('견적 유효기간 (일)'), '0');
    change(within(dialog).getByLabelText('동시 적재 간격 (mm)'), '1.234');
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

    expect(within(dialog).getByText('1,000 이하로 입력해주세요.')).toBeTruthy();
    expect(within(dialog).getByText('100 이하로 입력해주세요.')).toBeTruthy();
    expect(
      within(dialog).getByText('0보다 큰 값을 입력해주세요.'),
    ).toBeTruthy();
    expect(
      within(dialog).getByText('소수 2자리까지 입력할 수 있어요.'),
    ).toBeTruthy();
    // 입력하기 전에 허용 범위를 안내한다
    expect(
      within(dialog).getByText(/원가에 더하는 이익 비율이에요/),
    ).toBeTruthy();
    expect(document.activeElement).toBe(
      within(dialog).getByLabelText('마진율 (%)'),
    );
    expect(countOf(calls, SETTING('PRICING'))).toBe(0);

    // 칸을 고치면 그 칸의 오류는 사라진다
    change(within(dialog).getByLabelText('마진율 (%)'), '35');
    expect(within(dialog).queryByText('1,000 이하로 입력해주세요.')).toBeNull();
  });

  it('취소하면 서버에 아무것도 보내지 않고 닫는다', async () => {
    const calls = fakeBackend({ [POLICY]: () => json(200, samplePolicy) });
    const dialog = await openDialog(NAME);
    change(within(dialog).getByLabelText('마진율 (%)'), '99');
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });

  it('서버가 400으로 거절하면 해당 칸에 사유를 붙이고 나머지는 안내 영역에 모은다', async () => {
    fakeBackend({
      [POLICY]: () => json(200, samplePolicy),
      [SETTING('PRICING')]: () =>
        json(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: '정책을 저장할 수 없습니다',
            details: {
              fields: [
                { path: 'value.vat_rate', reason: '서버가 본 부가세율 오류' },
                {
                  path: 'settings.PRICING.default_machine_code',
                  reason: '활성 장비여야 함',
                },
                {
                  path: 'machineProfiles',
                  reason: '활성 장비가 1개 이상 필요',
                },
                // 다른 키의 오류는 칸에 붙이지 않는다
                { path: 'settings.RAG.top_k', reason: '다른 설정의 오류' },
              ],
            },
          },
        }),
    });
    const dialog = await openDialog(NAME);
    change(within(dialog).getByLabelText('마진율 (%)'), '35');
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('저장할 수 없는 내용이 있어요');
    expect(alert.textContent).toContain('활성 장비가 1개 이상 필요');
    expect(alert.textContent).toContain('다른 설정의 오류');
    expect(within(dialog).getByText('서버가 본 부가세율 오류')).toBeTruthy();
    expect(within(dialog).getByText('활성 장비여야 함')).toBeTruthy();
    expect(
      within(dialog)
        .getByLabelText('부가세율 (%)')
        .getAttribute('aria-invalid'),
    ).toBe('true');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('다른 관리자가 먼저 저장했으면(409) 안내하고 최신 정책을 다시 불러온다', async () => {
    let policyCalls = 0;
    const calls = fakeBackend({
      [POLICY]: () =>
        json(200, ++policyCalls === 1 ? samplePolicy : savedWith({})),
      [SETTING('PRICING')]: () => apiError(409, 'POLICY_VERSION_CONFLICT'),
    });
    const dialog = await openDialog(NAME);
    change(within(dialog).getByLabelText('마진율 (%)'), '35');
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('다른 관리자가 먼저 정책을 저장했어요');
    fireEvent.click(
      within(alert).getByRole('button', { name: '최신 정책 다시 불러오기' }),
    );

    await waitFor(() => expect(countOf(calls, POLICY)).toBe(2));
    await screen.findByRole('region', { name: '이력 보정' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      screen.getByText(/최신 정책을 다시 불러왔어요/).textContent,
    ).toContain('다시 저장해주세요');
    expect(
      screen.getByRole('heading', { level: 1 }).parentElement?.textContent,
    ).toContain('2026-11-04 16:00');
  });

  it('저장하는 동안 버튼을 잠가 같은 저장을 두 번 보내지 않는다', async () => {
    let release: () => void = () => undefined;
    const calls = fakeBackend({
      [POLICY]: () => json(200, samplePolicy),
      [SETTING('PRICING')]: () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(json(200, savedWith({})));
        }),
    });
    const dialog = await openDialog(NAME);
    change(within(dialog).getByLabelText('마진율 (%)'), '35');
    const save = within(dialog).getByRole('button', { name: '저장' });
    fireEvent.click(save);
    fireEvent.click(save);

    await waitFor(() =>
      expect(
        within(dialog).getByRole('button', { name: '저장 중' }),
      ).toBeTruthy(),
    );
    expect(
      (
        within(dialog).getByRole('button', {
          name: '취소',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(countOf(calls, SETTING('PRICING'))).toBe(1);
    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('이력 보정 수정', () => {
  const NAME = '이력 보정 수정';

  it('값 전체를 보내고 새 값을 반영한다', async () => {
    const saved = { ...samplePolicy.settings.RAG, top_k: 8, clamp_max: 1.8 };
    const calls = fakeBackend({
      [POLICY]: () => json(200, samplePolicy),
      [SETTING('RAG')]: () => json(200, savedWith({ RAG: saved })),
    });
    const dialog = await openDialog(NAME);
    change(within(dialog).getByLabelText('참고할 이력 수 (건)'), '8');
    change(within(dialog).getByLabelText('보정 계수 상한'), '1.8');
    expect(
      within(dialog).getByText('바꾼 항목 2개: 참고할 이력 수, 보정 계수 상한'),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodyOf(calls, SETTING('RAG'))).toEqual({
      baseVersion: samplePolicy.version,
      value: saved,
    });
    expect(
      screen.getByRole('region', { name: '이력 보정' }).textContent,
    ).toContain('참고할 이력 수8건');
  });

  it('하한이 상한보다 크면 서버로 보내지 않고 상한 칸에 알려 준다', async () => {
    const calls = fakeBackend({ [POLICY]: () => json(200, samplePolicy) });
    const dialog = await openDialog(NAME);
    change(within(dialog).getByLabelText('보정 계수 하한'), '3');
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(
      within(dialog).getByText('보정 계수 하한 이상이어야 해요.'),
    ).toBeTruthy();
    expect(document.activeElement).toBe(
      within(dialog).getByLabelText('보정 계수 상한'),
    );
    expect(countOf(calls, SETTING('RAG'))).toBe(0);
  });

  it('서버의 clamp_max 오류를 상한 칸에 붙인다', async () => {
    fakeBackend({
      [POLICY]: () => json(200, samplePolicy),
      [SETTING('RAG')]: () =>
        json(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'x',
            details: {
              fields: [
                { path: 'value.clamp_max', reason: 'clamp_min 이상이어야 함' },
              ],
            },
          },
        }),
    });
    const dialog = await openDialog(NAME);
    change(within(dialog).getByLabelText('참고할 이력 수 (건)'), '6');
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(
      await within(dialog).findByText('clamp_min 이상이어야 함'),
    ).toBeTruthy();
    expect(
      within(dialog)
        .getByLabelText('보정 계수 상한')
        .getAttribute('aria-invalid'),
    ).toBe('true');
  });
});

describe('휴일 수정', () => {
  const NAME = '휴일 수정';

  async function openHolidayDialog(policy: Policy = samplePolicy) {
    fakeBackend({ [POLICY]: () => json(200, policy) });
    return openDialog(NAME);
  }

  it('휴일을 추가하면 날짜순으로 보이고 저장하면 값 전체를 보낸다', async () => {
    const calls = fakeBackend({
      [POLICY]: () => json(200, withHolidays),
      [SETTING('CALENDAR')]: () =>
        json(
          200,
          savedWith({
            CALENDAR: { holidays: ['2026-10-09', '2026-11-11', '2026-12-25'] },
          }),
        ),
    });
    const dialog = await openDialog(NAME);
    const list = within(dialog).getByRole('list', { name: '등록된 휴일' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['2026-10-09', '2026-12-25']);

    change(within(dialog).getByLabelText('추가할 휴일 날짜'), '2026-11-11');
    fireEvent.click(within(dialog).getByRole('button', { name: '휴일 추가' }));
    expect(
      within(within(dialog).getByRole('list', { name: '등록된 휴일' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['2026-10-09', '2026-11-11', '2026-12-25']);
    expect(within(dialog).getByText('바꾼 항목 1개: 휴일')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodyOf(calls, SETTING('CALENDAR'))).toEqual({
      baseVersion: samplePolicy.version,
      value: { holidays: ['2026-10-09', '2026-11-11', '2026-12-25'] },
    });
    expect(
      within(screen.getByRole('list', { name: '등록된 휴일' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['2026-10-09', '2026-11-11', '2026-12-25']);
  });

  it('휴일을 지우고 저장할 수 있고, 모두 지우면 빈 목록을 보낸다', async () => {
    const calls = fakeBackend({
      [POLICY]: () => json(200, withHolidays),
      [SETTING('CALENDAR')]: () =>
        json(200, savedWith({ CALENDAR: { holidays: [] } })),
    });
    const dialog = await openDialog(NAME);
    fireEvent.click(
      within(dialog).getByRole('button', { name: '2026-10-09 휴일 삭제' }),
    );
    fireEvent.click(
      within(dialog).getByRole('button', { name: '2026-12-25 휴일 삭제' }),
    );
    expect(within(dialog).getByText('등록된 휴일이 없어요.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodyOf(calls, SETTING('CALENDAR'))).toMatchObject({
      value: { holidays: [] },
    });
    expect(screen.getByText('등록된 휴일이 없어요.')).toBeTruthy();
  });

  it('빈 값 · 없는 날짜 · 이미 있는 날짜는 추가하지 않고 이유를 알려 준다', async () => {
    const dialog = await openHolidayDialog(withHolidays);
    const add = within(dialog).getByRole('button', { name: '휴일 추가' });
    fireEvent.click(add);
    expect(within(dialog).getByText('추가할 날짜를 골라주세요.')).toBeTruthy();

    change(within(dialog).getByLabelText('추가할 휴일 날짜'), '2026-10-09');
    fireEvent.click(add);
    expect(within(dialog).getByText('이미 등록된 휴일이에요.')).toBeTruthy();

    // 날짜를 다시 고르면 이전 안내는 사라진다
    change(within(dialog).getByLabelText('추가할 휴일 날짜'), '2026-10-10');
    expect(within(dialog).queryByText('이미 등록된 휴일이에요.')).toBeNull();
    expect(
      within(
        within(dialog).getByRole('list', { name: '등록된 휴일' }),
      ).getAllByRole('listitem'),
    ).toHaveLength(2);
    // 날짜 칸을 비우면 바뀐 게 없으니 저장은 막혀 있다
    change(within(dialog).getByLabelText('추가할 휴일 날짜'), '');
    expect(
      (
        within(dialog).getByRole('button', {
          name: '저장',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it('날짜만 고르고 휴일 추가를 누르지 않으면 저장하지 않고 안내한다', async () => {
    const calls = fakeBackend({ [POLICY]: () => json(200, withHolidays) });
    const dialog = await openDialog(NAME);
    const save = within(dialog).getByRole('button', {
      name: '저장',
    }) as HTMLButtonElement;
    // 입력 칸 옆에 먼저 알려 준다
    expect(
      within(dialog).getByText(
        '날짜를 고른 뒤 ‘휴일 추가’를 눌러야 목록에 들어가요.',
      ),
    ).toBeTruthy();
    expect(save.disabled).toBe(true);

    // 다른 변경이 없어도 저장 버튼이 꺼지지 않고, 눌러 보면 이유가 나온다
    const date = within(dialog).getByLabelText('추가할 휴일 날짜');
    change(date, '2026-11-11');
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(
      await within(dialog).findByText(
        /고른 날짜 ‘2026-11-11’가 아직 목록에 없어요/,
      ),
    ).toBeTruthy();
    expect(countOf(calls, SETTING('CALENDAR'))).toBe(0);
    expect(document.activeElement).toBe(date);

    // 날짜를 바꾸면 안내가 사라진다
    change(date, '2026-11-12');
    expect(within(dialog).queryByText(/아직 목록에 없어요/)).toBeNull();
  });

  it('휴일을 지운 채 날짜만 남겨 두어도 그 날짜가 조용히 빠지지 않는다', async () => {
    const calls = fakeBackend({ [POLICY]: () => json(200, withHolidays) });
    const dialog = await openDialog(NAME);
    fireEvent.click(
      within(dialog).getByRole('button', { name: '2026-10-09 휴일 삭제' }),
    );
    change(within(dialog).getByLabelText('추가할 휴일 날짜'), '2026-11-11');
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(await within(dialog).findByText(/아직 목록에 없어요/)).toBeTruthy();
    expect(countOf(calls, SETTING('CALENDAR'))).toBe(0);
  });

  it('날짜 칸에서 Enter를 누르면 저장이 아니라 휴일 추가가 된다', async () => {
    const calls = fakeBackend({ [POLICY]: () => json(200, samplePolicy) });
    const dialog = await openDialog(NAME);
    const date = within(dialog).getByLabelText('추가할 휴일 날짜');
    change(date, '2026-05-05');
    fireEvent.keyDown(date, { key: 'Enter' });
    expect(
      within(within(dialog).getByRole('list', { name: '등록된 휴일' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['2026-05-05']);
    expect(countOf(calls, SETTING('CALENDAR'))).toBe(0);
  });
});
