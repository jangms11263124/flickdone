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
import { ReviewRulesScreen } from './review-rules-screen';

const POLICY = 'GET /api/v1/admin/policy';
const SETTING = (key: string) => `PATCH /api/v1/admin/settings/${key}`;
const NEXT_VERSION = '2026-11-04T07:00:00.000Z'; // 한국 시간 2026-11-04 16:00

/** 키워드가 있는 현재 정책. 샘플 정책의 REVIEW는 키워드가 비어 있다 */
const REVIEW = {
  ...samplePolicy.settings.REVIEW,
  keywords: ['의료', 'FDA'],
  prohibited_keywords: ['총기'],
};
const POLICY_WITH_KEYWORDS: Policy = {
  ...samplePolicy,
  settings: { ...samplePolicy.settings, REVIEW },
};

/** 저장 뒤 서버가 돌려주는 새 정책 (설정 일부만 바뀜) */
const savedWith = (settings: Partial<Settings>): Policy => ({
  ...POLICY_WITH_KEYWORDS,
  version: NEXT_VERSION,
  settings: { ...POLICY_WITH_KEYWORDS.settings, ...settings },
});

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
  render(<ReviewRulesScreen />);
  return screen.findByRole('region', { name: '검토 조건' });
}

async function openDialog(name: string) {
  await openScreen();
  fireEvent.click(screen.getByRole('button', { name }));
  return screen.findByRole('dialog', { name });
}

const saveButton = (dialog: HTMLElement) =>
  within(dialog).getByRole('button', { name: '저장' });

describe('검토 조건 화면 조회', () => {
  it('검토 조건, 주의 · 금지 키워드, DFM 기준값을 묶음별로 단위와 함께 보여 준다', async () => {
    fakeBackend({ [POLICY]: () => json(200, POLICY_WITH_KEYWORDS) });
    signIn('ADMIN');
    render(<ReviewRulesScreen />);
    expect(screen.getByRole('status').textContent).toContain('불러오는 중');

    const review = await screen.findByRole('region', { name: '검토 조건' });
    expect(review.textContent).toContain('검토 금액 기준3,000,000원 이상');
    expect(review.textContent).toContain('검토 수량 기준100개 이상');
    // 서버 mm³ 5,000,000이 리터로, 비율 0.1이 퍼센트로 보인다
    expect(review.textContent).toContain('레진 탱크 용량5L');
    expect(review.textContent).toContain('되물음 최대 횟수3회');
    expect(review.textContent).toContain('회신 목표 시간4영업시간');
    expect(review.textContent).toContain('치수 허용 비율±10%');

    const words = within(
      screen.getByRole('region', { name: '주의 · 금지 키워드' }),
    );
    expect(words.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '의료',
      'FDA',
      '총기',
    ]);
    expect(
      within(words.getByRole('list', { name: '등록된 금지 키워드' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['총기']);

    const dfm = screen.getByRole('region', { name: 'DFM 기준값' });
    expect(dfm.textContent).toContain('벽 두께 제작 불가 기준0.4mm 미만');
    expect(dfm.textContent).toContain('미세 형상 경고 기준0.3mm 미만');
    expect(dfm.textContent).toContain('오버행 경고 비율30% 초과');
    expect(
      screen.getByRole('heading', { level: 1 }).parentElement?.textContent,
    ).toContain('정책 버전 2026-10-21 14:12');
  });

  it('키워드가 없으면 없다고 알려 준다', async () => {
    fakeBackend({ [POLICY]: () => json(200, samplePolicy) });
    await openScreen();
    const words = screen.getByRole('region', { name: '주의 · 금지 키워드' });
    expect(words.textContent).toContain('등록된 주의 키워드가 없어요.');
    expect(words.textContent).toContain('등록된 금지 키워드가 없어요.');
  });

  it('운영자는 조회만 할 수 있고 수정 버튼이 없다', async () => {
    fakeBackend({ [POLICY]: () => json(200, POLICY_WITH_KEYWORDS) });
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
    render(<ReviewRulesScreen />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('불러오지 못했어요');
    fireEvent.click(within(alert).getByRole('button', { name: '다시 시도' }));
    await screen.findByRole('region', { name: 'DFM 기준값' });
    expect(countOf(calls, POLICY)).toBe(2);

    cleanup();
    fakeBackend({ [POLICY]: () => apiError(404, 'NOT_FOUND') });
    render(<ReviewRulesScreen />);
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
        <ReviewRulesScreen />
      </Boundary>,
    );
    expect(await screen.findByText(/경계가 받음: ApiError/)).toBeTruthy();
  });
});

describe('검토 조건 수정', () => {
  const NAME = '검토 조건 수정';

  it('입력 칸에 화면 단위로 보이고, 바뀌기 전에는 저장할 수 없다', async () => {
    fakeBackend({ [POLICY]: () => json(200, POLICY_WITH_KEYWORDS) });
    const dialog = await openDialog(NAME);
    const value = (label: string) =>
      (within(dialog).getByLabelText(label) as HTMLInputElement).value;
    expect(value('검토 금액 기준 (원)')).toBe('3000000');
    expect(value('검토 수량 기준 (개)')).toBe('100');
    expect(value('레진 탱크 용량 (L)')).toBe('5');
    expect(value('되물음 최대 횟수 (회)')).toBe('3');
    expect(value('회신 목표 시간 (영업시간)')).toBe('4');
    expect(value('치수 허용 비율 (%)')).toBe('10');
    expect((saveButton(dialog) as HTMLButtonElement).disabled).toBe(true);
    expect(within(dialog).getByText('아직 바꾼 내용이 없어요.')).toBeTruthy();
    // 입력하기 전에 단위와 허용 범위를 안내한다
    expect(within(dialog).getByText(/1L = 1,000,000mm³/)).toBeTruthy();
    expect(within(dialog).getByText(/1 이상 10 이하의 정수/)).toBeTruthy();
  });

  it('바꾼 칸만 안내하고 값 전체(키워드 포함)를 baseVersion · 변경 사유와 함께 서버 단위로 보낸 뒤 새 정책 버전을 반영한다', async () => {
    const saved = {
      ...REVIEW,
      quote_total_krw_gte: 5_000_000,
      resin_tank_mm3: 2_500_000,
      ai_clarification_max_rounds: 5,
      dimension_tolerance: 0.125,
    };
    const calls = fakeBackend({
      [POLICY]: () => json(200, POLICY_WITH_KEYWORDS),
      [SETTING('REVIEW')]: () => json(200, savedWith({ REVIEW: saved })),
    });
    const dialog = await openDialog(NAME);

    change(within(dialog).getByLabelText('검토 금액 기준 (원)'), '5000000');
    change(within(dialog).getByLabelText('레진 탱크 용량 (L)'), '2.5');
    change(within(dialog).getByLabelText('되물음 최대 횟수 (회)'), '5');
    change(within(dialog).getByLabelText('치수 허용 비율 (%)'), '12.5');
    change(within(dialog).getByLabelText('변경 사유 (선택)'), '탱크 교체');
    expect(
      within(dialog).getByText(
        '바꾼 항목 4개: 검토 금액 기준, 레진 탱크 용량, 되물음 최대 횟수, 치수 허용 비율',
      ),
    ).toBeTruthy();
    fireEvent.click(saveButton(dialog));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // 고치지 않은 칸과 키워드도 현재 값 그대로 담긴다 (설정은 값 전체를 교체한다)
    expect(bodyOf(calls, SETTING('REVIEW'))).toEqual({
      baseVersion: POLICY_WITH_KEYWORDS.version,
      changeNote: '탱크 교체',
      value: saved,
    });
    expect(screen.getByRole('status').textContent).toContain(
      '검토 조건을 수정했어요. 정책 버전 2026-11-04 16:00으로 저장했고 이후 견적 판정에 바로 반영돼요.',
    );
    const review = screen.getByRole('region', { name: '검토 조건' });
    expect(review.textContent).toContain('검토 금액 기준5,000,000원 이상');
    expect(review.textContent).toContain('레진 탱크 용량2.5L');
    expect(review.textContent).toContain('되물음 최대 횟수5회');
    expect(review.textContent).toContain('치수 허용 비율±12.5%');
  });

  it('범위를 넘는 입력은 서버로 보내지 않고 칸마다 오류를 보여 준 뒤 첫 오류 칸에 포커스한다', async () => {
    const calls = fakeBackend({ [POLICY]: () => json(200, samplePolicy) });
    const dialog = await openDialog(NAME);
    change(within(dialog).getByLabelText('치수 허용 비율 (%)'), '101');
    change(within(dialog).getByLabelText('레진 탱크 용량 (L)'), '0');
    change(within(dialog).getByLabelText('되물음 최대 횟수 (회)'), '11');
    change(within(dialog).getByLabelText('회신 목표 시간 (영업시간)'), '1.234');
    change(within(dialog).getByLabelText('검토 수량 기준 (개)'), '1.5');
    fireEvent.click(saveButton(dialog));

    expect(within(dialog).getByText('100 이하로 입력해주세요.')).toBeTruthy();
    expect(
      within(dialog).getByText('0보다 큰 값을 입력해주세요.'),
    ).toBeTruthy();
    expect(within(dialog).getByText('10 이하로 입력해주세요.')).toBeTruthy();
    expect(
      within(dialog).getByText('소수 2자리까지 입력할 수 있어요.'),
    ).toBeTruthy();
    expect(
      within(dialog).getByText('소수 없이 정수로 입력해주세요.'),
    ).toBeTruthy();
    // 화면 위쪽 칸(검토 수량 기준)부터 포커스한다
    expect(document.activeElement).toBe(
      within(dialog).getByLabelText('검토 수량 기준 (개)'),
    );
    expect(countOf(calls, SETTING('REVIEW'))).toBe(0);

    // 칸을 고치면 그 칸의 오류는 사라진다
    change(within(dialog).getByLabelText('치수 허용 비율 (%)'), '10');
    expect(within(dialog).queryByText('100 이하로 입력해주세요.')).toBeNull();
  });

  it('변경 사유가 500자를 넘으면 보내지 않고 알려 준다', async () => {
    const calls = fakeBackend({ [POLICY]: () => json(200, samplePolicy) });
    const dialog = await openDialog(NAME);
    change(within(dialog).getByLabelText('검토 수량 기준 (개)'), '50');
    change(within(dialog).getByLabelText('변경 사유 (선택)'), '가'.repeat(501));
    fireEvent.click(saveButton(dialog));
    expect(
      within(dialog).getByText('변경 사유는 500자 이내로 입력해주세요.'),
    ).toBeTruthy();
    expect(countOf(calls, SETTING('REVIEW'))).toBe(0);
  });

  it('서버가 400으로 거절하면 해당 칸에 사유를 붙이고 나머지는 안내 영역에 모은다', async () => {
    fakeBackend({
      [POLICY]: () => json(200, POLICY_WITH_KEYWORDS),
      [SETTING('REVIEW')]: () =>
        json(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: '정책을 저장할 수 없습니다',
            details: {
              fields: [
                {
                  path: 'value.resin_tank_mm3',
                  reason: '서버가 본 탱크 용량 오류',
                },
                {
                  path: 'value.ai_clarification_max_rounds',
                  reason: '서버가 본 되물음 횟수 오류',
                },
                {
                  path: 'settings.PRICING.default_machine_code',
                  reason: '기본 장비 오류',
                },
              ],
            },
          },
        }),
    });
    const dialog = await openDialog(NAME);
    change(within(dialog).getByLabelText('검토 수량 기준 (개)'), '50');
    fireEvent.click(saveButton(dialog));

    await within(dialog).findByText('서버가 본 탱크 용량 오류');
    expect(within(dialog).getByText('서버가 본 되물음 횟수 오류')).toBeTruthy();
    const alert = within(dialog).getByRole('alert');
    expect(alert.textContent).toContain('저장할 수 없는 내용이 있어요');
    expect(alert.textContent).toContain('기본 장비 오류');
    // 입력한 값은 그대로 남는다
    expect(
      (within(dialog).getByLabelText('검토 수량 기준 (개)') as HTMLInputElement)
        .value,
    ).toBe('50');
  });

  it('다른 관리자가 먼저 저장했으면(409) 안내하고, 최신 정책을 다시 불러오면 닫고 새 값을 보인다', async () => {
    let reloaded = false;
    const calls = fakeBackend({
      [POLICY]: () =>
        json(
          200,
          reloaded
            ? savedWith({ REVIEW: { ...REVIEW, item_quantity_gte: 30 } })
            : POLICY_WITH_KEYWORDS,
        ),
      [SETTING('REVIEW')]: () => apiError(409, 'POLICY_VERSION_CONFLICT'),
    });
    const dialog = await openDialog(NAME);
    change(within(dialog).getByLabelText('검토 수량 기준 (개)'), '50');
    fireEvent.click(saveButton(dialog));

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('다른 관리자가 먼저 정책을 저장했어요');
    reloaded = true;
    fireEvent.click(
      within(alert).getByRole('button', { name: '최신 정책 다시 불러오기' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() =>
      expect(
        screen.getByRole('region', { name: '검토 조건' }).textContent,
      ).toContain('검토 수량 기준30개 이상'),
    );
    expect(countOf(calls, POLICY)).toBe(2);
    expect(screen.getByRole('status').textContent).toContain(
      '최신 정책을 다시 불러왔어요',
    );
  });

  it('권한이 없거나(403) 연결이 끊기면 대화상자 안에 알린다', async () => {
    let response: () => Response = () => apiError(403, 'FORBIDDEN');
    fakeBackend({
      [POLICY]: () => json(200, POLICY_WITH_KEYWORDS),
      [SETTING('REVIEW')]: () => response(),
    });
    const dialog = await openDialog(NAME);
    change(within(dialog).getByLabelText('검토 수량 기준 (개)'), '50');
    fireEvent.click(saveButton(dialog));
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      '정책을 수정할 권한이 없어요',
    );

    response = () => {
      throw new TypeError('Failed to fetch');
    };
    fireEvent.click(saveButton(dialog));
    await waitFor(() =>
      expect(within(dialog).getByRole('alert').textContent).toContain(
        '서버에 연결하지 못했어요',
      ),
    );
  });

  it('저장하는 동안에는 저장 · 취소가 막혀 같은 저장을 두 번 보내지 않는다', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls = fakeBackend({
      [POLICY]: () => json(200, POLICY_WITH_KEYWORDS),
      [SETTING('REVIEW')]: async () => {
        await gate;
        return json(200, savedWith({}));
      },
    });
    const dialog = await openDialog(NAME);
    change(within(dialog).getByLabelText('검토 수량 기준 (개)'), '50');
    fireEvent.click(saveButton(dialog));

    await waitFor(() =>
      expect(
        (
          within(dialog).getByRole('button', {
            name: '저장 중',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true),
    );
    expect(
      (
        within(dialog).getByRole('button', {
          name: '취소',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.submit(dialog.querySelector('form')!);
    expect(countOf(calls, SETTING('REVIEW'))).toBe(1);

    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(countOf(calls, SETTING('REVIEW'))).toBe(1);
  });
});

describe('주의 · 금지 키워드 수정', () => {
  const NAME = '주의 · 금지 키워드 수정';
  const group = (dialog: HTMLElement, name: string) =>
    within(dialog).getByRole('group', { name });

  it('현재 키워드가 목록에 보이고 바뀌기 전에는 저장할 수 없다', async () => {
    fakeBackend({ [POLICY]: () => json(200, POLICY_WITH_KEYWORDS) });
    const dialog = await openDialog(NAME);
    expect(
      within(within(dialog).getByRole('list', { name: '등록된 주의 키워드' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['의료', 'FDA']);
    expect(group(dialog, '금지 키워드').textContent).toContain('총기');
    expect((saveButton(dialog) as HTMLButtonElement).disabled).toBe(true);
  });

  it('키워드를 추가 · 삭제하고 값 전체를 보낸다. 다른 REVIEW 항목은 현재 값 그대로다', async () => {
    const saved = {
      ...REVIEW,
      keywords: ['의료', 'FDA', '식품'],
      prohibited_keywords: [],
    };
    const calls = fakeBackend({
      [POLICY]: () => json(200, POLICY_WITH_KEYWORDS),
      [SETTING('REVIEW')]: () => json(200, savedWith({ REVIEW: saved })),
    });
    const dialog = await openDialog(NAME);

    // 추가 버튼으로 더하고, 금지 키워드는 지운다
    const caution = group(dialog, '주의 키워드');
    change(within(caution).getByLabelText('추가할 주의 키워드'), '  식품 ');
    fireEvent.click(within(caution).getByRole('button', { name: '추가' }));
    expect(caution.textContent).toContain('식품');
    expect(caution.textContent).toContain('3 / 100');
    fireEvent.click(within(dialog).getByRole('button', { name: '총기 삭제' }));
    expect(
      within(dialog).getByText('등록된 금지 키워드가 없어요.'),
    ).toBeTruthy();
    expect(
      within(dialog).getByText('바꾼 항목 2개: 주의 키워드, 금지 키워드'),
    ).toBeTruthy();
    change(within(dialog).getByLabelText('변경 사유 (선택)'), '키워드 정리');
    fireEvent.click(saveButton(dialog));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodyOf(calls, SETTING('REVIEW'))).toEqual({
      baseVersion: POLICY_WITH_KEYWORDS.version,
      changeNote: '키워드 정리',
      value: saved,
    });
    expect(screen.getByRole('status').textContent).toContain(
      '주의 · 금지 키워드를 수정했어요.',
    );
    const words = screen.getByRole('region', { name: '주의 · 금지 키워드' });
    expect(words.textContent).toContain('식품');
    expect(words.textContent).toContain('등록된 금지 키워드가 없어요.');
  });

  it('입력 칸에서 Enter를 누르면 저장이 아니라 키워드 추가다', async () => {
    const calls = fakeBackend({
      [POLICY]: () => json(200, POLICY_WITH_KEYWORDS),
    });
    const dialog = await openDialog(NAME);
    const prohibited = group(dialog, '금지 키워드');
    const input = within(prohibited).getByLabelText('추가할 금지 키워드');
    change(input, '무기');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(prohibited.textContent).toContain('무기');
    expect((input as HTMLInputElement).value).toBe('');
    expect(countOf(calls, SETTING('REVIEW'))).toBe(0);
  });

  it('빈 값 · 중복(공백 · 대소문자 무시) · 반대 목록의 키워드는 오류를 보이고, 입력하면 오류가 사라진다', async () => {
    fakeBackend({ [POLICY]: () => json(200, POLICY_WITH_KEYWORDS) });
    const dialog = await openDialog(NAME);
    const caution = group(dialog, '주의 키워드');
    const input = within(caution).getByLabelText('추가할 주의 키워드');
    const add = () =>
      fireEvent.click(within(caution).getByRole('button', { name: '추가' }));

    add();
    expect(
      within(caution).getByText('추가할 키워드를 입력해주세요.'),
    ).toBeTruthy();
    change(input, 'fda');
    expect(
      within(caution).queryByText('추가할 키워드를 입력해주세요.'),
    ).toBeNull();
    add();
    expect(within(caution).getByText('이미 등록된 키워드예요.')).toBeTruthy();
    change(input, '총기');
    add();
    expect(
      within(caution).getByText('이미 금지 키워드에 등록된 키워드예요.'),
    ).toBeTruthy();
    // 거절된 글자는 목록에 들어가지 않는다
    expect(within(caution).getAllByRole('listitem')).toHaveLength(2);
  });

  it('추가를 누르지 않은 글자가 있으면 저장하지 않고 알려 준다', async () => {
    const calls = fakeBackend({
      [POLICY]: () => json(200, POLICY_WITH_KEYWORDS),
    });
    const dialog = await openDialog(NAME);
    const caution = group(dialog, '주의 키워드');
    change(within(caution).getByLabelText('추가할 주의 키워드'), '식품');
    // 아직 목록에 넣지 않았어도 저장 버튼을 눌러 이유를 볼 수 있다
    expect((saveButton(dialog) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(saveButton(dialog));
    expect(
      within(caution).getByText(
        /적어 둔 ‘식품’가 아직 주의 키워드 목록에 없어요/,
      ),
    ).toBeTruthy();
    expect(countOf(calls, SETTING('REVIEW'))).toBe(0);
  });

  it('서버가 키워드 오류로 거절하면 해당 목록에 사유를 붙인다', async () => {
    fakeBackend({
      [POLICY]: () => json(200, POLICY_WITH_KEYWORDS),
      [SETTING('REVIEW')]: () =>
        json(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'x',
            details: {
              fields: [
                {
                  path: 'value.prohibited_keywords.0',
                  reason: '서버가 본 금지 키워드 오류',
                },
              ],
            },
          },
        }),
    });
    const dialog = await openDialog(NAME);
    fireEvent.click(within(dialog).getByRole('button', { name: '총기 삭제' }));
    fireEvent.click(saveButton(dialog));
    expect(
      await within(dialog).findByText('서버가 본 금지 키워드 오류'),
    ).toBeTruthy();
    expect(group(dialog, '금지 키워드').textContent).toContain(
      '서버가 본 금지 키워드 오류',
    );
  });
});

describe('DFM 기준값 수정', () => {
  const NAME = 'DFM 기준값 수정';

  it('입력 칸에 화면 단위로 보이고, 바꾼 칸을 서버 단위로 바꿔 값 전체를 보낸다', async () => {
    const saved = {
      min_wall_fail_mm: 0.5,
      min_feature_warn_mm: 0.3,
      overhang_warn_ratio: 0.275,
    };
    const calls = fakeBackend({
      [POLICY]: () => json(200, POLICY_WITH_KEYWORDS),
      [SETTING('DFM')]: () => json(200, savedWith({ DFM: saved })),
    });
    const dialog = await openDialog(NAME);
    const value = (label: string) =>
      (within(dialog).getByLabelText(label) as HTMLInputElement).value;
    expect(value('벽 두께 제작 불가 기준 (mm)')).toBe('0.4');
    expect(value('미세 형상 경고 기준 (mm)')).toBe('0.3');
    // 서버 비율 0.3이 퍼센트(30)로 보인다
    expect(value('오버행 경고 비율 (%)')).toBe('30');

    change(within(dialog).getByLabelText('벽 두께 제작 불가 기준 (mm)'), '0.5');
    change(within(dialog).getByLabelText('오버행 경고 비율 (%)'), '27.5');
    expect(
      within(dialog).getByText(
        '바꾼 항목 2개: 벽 두께 제작 불가 기준, 오버행 경고 비율',
      ),
    ).toBeTruthy();
    fireEvent.click(saveButton(dialog));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodyOf(calls, SETTING('DFM'))).toEqual({
      baseVersion: POLICY_WITH_KEYWORDS.version,
      value: saved,
    });
    expect(screen.getByRole('status').textContent).toContain(
      'DFM 기준값을 수정했어요. 정책 버전 2026-11-04 16:00으로 저장했고',
    );
    const dfm = screen.getByRole('region', { name: 'DFM 기준값' });
    expect(dfm.textContent).toContain('벽 두께 제작 불가 기준0.5mm 미만');
    expect(dfm.textContent).toContain('오버행 경고 비율27.5% 초과');
  });

  it('범위를 넘는 입력은 서버로 보내지 않고 오류를 보여 준다', async () => {
    const calls = fakeBackend({ [POLICY]: () => json(200, samplePolicy) });
    const dialog = await openDialog(NAME);
    change(within(dialog).getByLabelText('벽 두께 제작 불가 기준 (mm)'), '0');
    change(within(dialog).getByLabelText('미세 형상 경고 기준 (mm)'), '11');
    change(within(dialog).getByLabelText('오버행 경고 비율 (%)'), '100.5');
    fireEvent.click(saveButton(dialog));

    expect(
      within(dialog).getByText('0보다 큰 값을 입력해주세요.'),
    ).toBeTruthy();
    expect(within(dialog).getByText('10 이하로 입력해주세요.')).toBeTruthy();
    expect(within(dialog).getByText('100 이하로 입력해주세요.')).toBeTruthy();
    expect(document.activeElement).toBe(
      within(dialog).getByLabelText('벽 두께 제작 불가 기준 (mm)'),
    );
    expect(countOf(calls, SETTING('DFM'))).toBe(0);
  });

  it('서버가 400으로 거절하면 해당 칸에 사유를 붙인다', async () => {
    fakeBackend({
      [POLICY]: () => json(200, POLICY_WITH_KEYWORDS),
      [SETTING('DFM')]: () =>
        json(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'x',
            details: {
              fields: [
                {
                  path: 'value.overhang_warn_ratio',
                  reason: '서버가 본 오버행 오류',
                },
              ],
            },
          },
        }),
    });
    const dialog = await openDialog(NAME);
    change(within(dialog).getByLabelText('오버행 경고 비율 (%)'), '40');
    fireEvent.click(saveButton(dialog));
    expect(
      await within(dialog).findByText('서버가 본 오버행 오류'),
    ).toBeTruthy();
  });

  it('취소하면 서버에 아무것도 보내지 않고 닫는다', async () => {
    const calls = fakeBackend({
      [POLICY]: () => json(200, POLICY_WITH_KEYWORDS),
    });
    const dialog = await openDialog(NAME);
    change(within(dialog).getByLabelText('오버행 경고 비율 (%)'), '99');
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });
});
