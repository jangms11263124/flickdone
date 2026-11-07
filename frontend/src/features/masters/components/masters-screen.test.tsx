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
import type { Policy } from '../api/masters-api';
import { samplePolicy } from '../test/sample-policy';
import { MastersScreen } from './masters-screen';

const POLICY = 'GET /api/v1/admin/policy';
const NEXT_VERSION = '2026-11-04T07:00:00.000Z'; // 한국 시간 2026-11-04 16:00
const savedPolicy = (patch: Partial<Policy>): Policy => ({
  ...samplePolicy,
  ...patch,
  version: NEXT_VERSION,
});
// 활성 재질이 둘이어야 한쪽을 비활성화할 수 있다
const twoActive: Policy = {
  ...samplePolicy,
  materials: samplePolicy.materials.map((m) => ({ ...m, active: true })),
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
  render(<MastersScreen />);
  return screen.findByRole('list', { name: '재질 목록' });
}

describe('재질 · 후공정 화면 조회', () => {
  it('현재 정책의 재질을 카드로 보여 주고 비활성 재질도 함께 표시한다', async () => {
    fakeBackend({ [POLICY]: () => json(200, samplePolicy) });
    signIn('ADMIN');
    render(<MastersScreen />);
    expect(screen.getByRole('status').textContent).toContain('불러오는 중');

    const list = await screen.findByRole('list', { name: '재질 목록' });
    const [grey, flex] = within(list).getAllByRole('listitem');
    expect(grey.textContent).toContain('스탠다드 그레이');
    expect(grey.textContent).toContain('STD_GREY');
    expect(grey.textContent).toContain('350원');
    expect(grey.textContent).toContain('0.05mm · 14초');
    expect(grey.textContent).toContain('0.10mm · 9초');
    expect(grey.textContent).toContain('기본 후처리');
    expect(grey.textContent).toContain('사용 중');
    expect(flex.textContent).toContain('비활성');
    expect(
      screen.getByRole('heading', { level: 1 }).parentElement?.textContent,
    ).toContain('정책 버전 2026-10-21 14:12');
    expect(screen.getByRole('tab', { name: '재질 2개' })).toBeTruthy();
  });

  it('후공정 탭에서 필수 · 비용 방식 · 비용 · 추가 납기 · 상태를 보여 준다', async () => {
    fakeBackend({ [POLICY]: () => json(200, samplePolicy) });
    await openScreen();
    fireEvent.mouseDown(screen.getByRole('tab', { name: '후공정 3개' }));

    const list = await screen.findByRole('list', { name: '후공정 목록' });
    const [basic, polish, paint] = within(list).getAllByRole('listitem');
    expect(basic.textContent).toContain('필수');
    expect(basic.textContent).toContain('품목당 고정 비용');
    expect(basic.textContent).toContain('2,000원');
    expect(basic.textContent).toContain('없음');
    expect(polish.textContent).toContain('표면적 비례 비용');
    expect(polish.textContent).toContain('15원');
    expect(polish.textContent).toContain('1영업일');
    expect(paint.textContent).toContain('비활성');
  });

  it('운영자는 조회만 할 수 있고 추가 · 편집 · 비활성화 버튼이 없다', async () => {
    fakeBackend({ [POLICY]: () => json(200, samplePolicy) });
    await openScreen('OPERATOR');
    expect(screen.getByText(/조회만 할 수 있어요/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '재질 추가' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^편집/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /비활성화/ })).toBeNull();
    fireEvent.mouseDown(screen.getByRole('tab', { name: '후공정 3개' }));
    await screen.findByRole('list', { name: '후공정 목록' });
    expect(screen.queryByRole('button', { name: '후공정 추가' })).toBeNull();
  });

  it('불러오기에 실패하면 안내와 다시 시도를 보여 주고 다시 받으면 목록이 나온다', async () => {
    let attempts = 0;
    const calls = fakeBackend({
      [POLICY]: () =>
        ++attempts === 1
          ? apiError(500, 'INTERNAL_ERROR')
          : json(200, samplePolicy),
    });
    signIn('ADMIN');
    render(<MastersScreen />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('불러오지 못했어요');
    fireEvent.click(within(alert).getByRole('button', { name: '다시 시도' }));
    await screen.findByRole('list', { name: '재질 목록' });
    expect(countOf(calls, POLICY)).toBe(2);
  });

  it('정책이 아직 없으면(404) 그 안내를 보여 준다', async () => {
    fakeBackend({ [POLICY]: () => apiError(404, 'NOT_FOUND') });
    signIn('ADMIN');
    render(<MastersScreen />);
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
        <MastersScreen />
      </Boundary>,
    );
    expect(await screen.findByText(/경계가 받음: ApiError/)).toBeTruthy();
  });
});

describe('재질 추가 · 편집', () => {
  async function openAddDialog() {
    await openScreen();
    fireEvent.click(screen.getByRole('button', { name: '재질 추가' }));
    return screen.findByRole('dialog', { name: '재질 추가' });
  }

  it('추가하면 baseVersion · 변경 사유와 함께 보내고 새 정책 버전을 반영한다', async () => {
    const created = {
      code: 'TOUGH',
      name: '터프',
      pricePerCm3Krw: 420,
      densityGCm3: 1.2,
      supportFactor: 0.25,
      minWallMm: 0.8,
      secPerLayer: { '0.10': 10 },
      finishesAllowed: ['BASIC'],
      active: true,
    };
    const calls = fakeBackend({
      [POLICY]: () => json(200, samplePolicy),
      'POST /api/v1/admin/materials': () =>
        json(
          201,
          savedPolicy({ materials: [...samplePolicy.materials, created] }),
        ),
    });
    const dialog = await openAddDialog();

    // 필수 후공정은 처음부터 골라져 있고 뺄 수 없다
    const basic = within(dialog).getByRole('checkbox', { name: /기본 후처리/ });
    expect((basic as HTMLInputElement).checked).toBe(true);
    expect((basic as HTMLInputElement).disabled).toBe(true);

    change(within(dialog).getByLabelText('코드'), 'tough');
    change(within(dialog).getByLabelText('이름'), '터프');
    change(within(dialog).getByLabelText('cm³당 단가 (원)'), '420');
    change(within(dialog).getByLabelText('밀도 (g/cm³)'), '1.2');
    change(within(dialog).getByLabelText('서포트 계수'), '0.25');
    change(within(dialog).getByLabelText('최소 벽 두께 (mm)'), '0.8');
    change(within(dialog).getByLabelText('1번째 줄 레이어 두께 (mm)'), '0.1');
    change(
      within(dialog).getByLabelText('1번째 줄 레이어당 출력 시간 (초)'),
      '10',
    );
    change(within(dialog).getByLabelText('변경 사유 (선택)'), '신규 레진 도입');
    fireEvent.click(within(dialog).getByRole('button', { name: '추가' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodyOf(calls, 'POST /api/v1/admin/materials')).toEqual({
      baseVersion: samplePolicy.version,
      changeNote: '신규 레진 도입',
      materials: [created],
    });
    expect(screen.getByRole('status').textContent).toContain(
      '‘터프’ 재질을 추가했어요. 정책 버전 2026-11-04 16:00으로 저장했고',
    );
    const list = screen.getByRole('list', { name: '재질 목록' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByRole('tab', { name: '재질 3개' })).toBeTruthy();
  });

  it('잘못된 입력은 서버로 보내지 않고 칸마다 오류를 보여 준 뒤 첫 오류 칸에 포커스한다', async () => {
    const calls = fakeBackend({ [POLICY]: () => json(200, samplePolicy) });
    const dialog = await openAddDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: '추가' }));

    expect(within(dialog).getByText('코드를 입력해주세요.')).toBeTruthy();
    // 금액 칸은 입력하기 전에 상한을 안내한다
    expect(
      within(dialog).getByText(/최대 2,147,483,647원까지 입력할 수 있어요/),
    ).toBeTruthy();
    expect(within(dialog).getByText('이름을 입력해주세요.')).toBeTruthy();
    expect(
      within(dialog).getAllByText('0 이상의 숫자로 입력해주세요.').length,
    ).toBeGreaterThan(3);
    expect(
      within(dialog).getByLabelText('코드').getAttribute('aria-invalid'),
    ).toBe('true');
    expect(document.activeElement).toBe(within(dialog).getByLabelText('코드'));
    expect(countOf(calls, 'POST /api/v1/admin/materials')).toBe(0);

    // 칸을 고치면 그 칸의 오류는 사라진다
    change(within(dialog).getByLabelText('코드'), 'tough');
    expect(within(dialog).queryByText('코드를 입력해주세요.')).toBeNull();
  });

  it('편집은 바꾼 항목만 PATCH로 보내고, 바꾼 게 없으면 저장할 수 없다', async () => {
    const calls = fakeBackend({
      [POLICY]: () => json(200, samplePolicy),
      'PATCH /api/v1/admin/materials': () =>
        json(
          200,
          savedPolicy({
            materials: samplePolicy.materials.map((m) =>
              m.code === 'STD_GREY' ? { ...m, pricePerCm3Krw: 400 } : m,
            ),
          }),
        ),
    });
    await openScreen();
    fireEvent.click(
      screen.getByRole('button', { name: '편집 스탠다드 그레이' }),
    );
    const dialog = await screen.findByRole('dialog', { name: '재질 편집' });

    const save = within(dialog).getByRole('button', { name: '저장' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(within(dialog).getByText('아직 바꾼 내용이 없어요.')).toBeTruthy();
    expect(
      (within(dialog).getByLabelText('코드') as HTMLInputElement).readOnly,
    ).toBe(true);

    change(within(dialog).getByLabelText('cm³당 단가 (원)'), '400');
    expect(within(dialog).getByText('바꾼 항목 1개: cm³당 단가')).toBeTruthy();
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(save);

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodyOf(calls, 'PATCH /api/v1/admin/materials')).toEqual({
      baseVersion: samplePolicy.version,
      materials: [{ code: 'STD_GREY', pricePerCm3Krw: 400 }],
    });
    expect(
      within(screen.getByRole('list', { name: '재질 목록' })).getAllByRole(
        'listitem',
      )[0].textContent,
    ).toContain('400원');
  });

  it('취소하면 서버에 아무것도 보내지 않고 닫는다', async () => {
    const calls = fakeBackend({ [POLICY]: () => json(200, samplePolicy) });
    const dialog = await openAddDialog();
    change(within(dialog).getByLabelText('이름'), '버릴 입력');
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });

  it('서버가 400으로 거절하면 해당 칸에 사유를 붙이고 나머지는 안내 영역에 모은다', async () => {
    fakeBackend({
      [POLICY]: () => json(200, samplePolicy),
      'POST /api/v1/admin/materials': () =>
        json(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: '정책을 저장할 수 없습니다',
            details: {
              fields: [
                { path: 'materials.0.code', reason: '이미 있음' },
                { path: 'materials', reason: '활성 재질이 1개 이상 필요' },
              ],
            },
          },
        }),
    });
    const dialog = await openAddDialog();
    change(within(dialog).getByLabelText('코드'), 'tough');
    change(within(dialog).getByLabelText('이름'), '터프');
    change(within(dialog).getByLabelText('cm³당 단가 (원)'), '420');
    change(within(dialog).getByLabelText('밀도 (g/cm³)'), '1.2');
    change(within(dialog).getByLabelText('서포트 계수'), '0.25');
    change(within(dialog).getByLabelText('최소 벽 두께 (mm)'), '0.8');
    change(within(dialog).getByLabelText('1번째 줄 레이어 두께 (mm)'), '0.1');
    change(
      within(dialog).getByLabelText('1번째 줄 레이어당 출력 시간 (초)'),
      '10',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: '추가' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('저장할 수 없는 내용이 있어요');
    expect(alert.textContent).toContain('활성 재질이 1개 이상 필요');
    expect(within(dialog).getByText('이미 있음')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('다른 관리자가 먼저 저장했으면(409) 안내하고 최신 정책을 다시 불러온다', async () => {
    let policyCalls = 0;
    const calls = fakeBackend({
      [POLICY]: () =>
        json(200, ++policyCalls === 1 ? samplePolicy : savedPolicy({})),
      'PATCH /api/v1/admin/materials': () =>
        apiError(409, 'POLICY_VERSION_CONFLICT'),
    });
    await openScreen();
    fireEvent.click(
      screen.getByRole('button', { name: '편집 스탠다드 그레이' }),
    );
    const dialog = await screen.findByRole('dialog', { name: '재질 편집' });
    change(within(dialog).getByLabelText('이름'), '새 이름');
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('다른 관리자가 먼저 정책을 저장했어요');
    fireEvent.click(
      within(alert).getByRole('button', { name: '최신 정책 다시 불러오기' }),
    );

    await waitFor(() => expect(countOf(calls, POLICY)).toBe(2));
    await screen.findByRole('list', { name: '재질 목록' });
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
      'PATCH /api/v1/admin/materials': () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(json(200, savedPolicy({})));
        }),
    });
    await openScreen();
    fireEvent.click(
      screen.getByRole('button', { name: '편집 스탠다드 그레이' }),
    );
    const dialog = await screen.findByRole('dialog', { name: '재질 편집' });
    change(within(dialog).getByLabelText('이름'), '새 이름');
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
    expect(countOf(calls, 'PATCH /api/v1/admin/materials')).toBe(1);
    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('비활성화 · 다시 활성화', () => {
  it('마지막 활성 재질은 비활성화할 수 없다고 이유와 함께 막는다', async () => {
    fakeBackend({ [POLICY]: () => json(200, samplePolicy) });
    await openScreen();
    const button = screen.getByRole('button', {
      name: '비활성화 스탠다드 그레이',
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText(/활성 재질이 1개 이상 있어야 해서/)).toBeTruthy();
    expect(button.getAttribute('aria-describedby')).toBe('STD_GREY-block');
  });

  it('필수 후공정을 허용하지 않는 비활성 재질은 활성화를 막고, 편집에서 허용하면 활성화할 수 있다', async () => {
    // 비활성 재질은 필수 후공정(기본 후처리)을 빼고도 저장할 수 있어서 이런 상태가 생긴다
    const lacking: Policy = {
      ...samplePolicy,
      materials: samplePolicy.materials.map((m) =>
        m.code === 'FLEX' ? { ...m, finishesAllowed: [] } : m,
      ),
    };
    const allowed = savedPolicy({
      materials: lacking.materials.map((m) =>
        m.code === 'FLEX' ? { ...m, finishesAllowed: ['BASIC'] } : m,
      ),
    });
    const calls = fakeBackend({
      [POLICY]: () => json(200, lacking),
      'PATCH /api/v1/admin/materials': () => json(200, allowed),
    });
    await openScreen();
    const button = screen.getByRole('button', {
      name: '다시 활성화 플렉시블',
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-describedby')).toBe('FLEX-block');
    const reason = screen.getByText(
      /필수 후공정\(기본 후처리\)이 허용 후공정에 없어서/,
    );
    expect(reason.textContent).toContain('편집에서 먼저 허용해주세요');

    // 안내대로 편집에서 허용한다 (비활성 재질이라 필수 후공정 체크도 바꿀 수 있다)
    fireEvent.click(screen.getByRole('button', { name: '편집 플렉시블' }));
    const dialog = await screen.findByRole('dialog', { name: '재질 편집' });
    const basic = within(dialog).getByRole('checkbox', {
      name: /기본 후처리/,
    }) as HTMLInputElement;
    expect(basic.disabled).toBe(false);
    fireEvent.click(basic);
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodyOf(calls, 'PATCH /api/v1/admin/materials')).toEqual({
      baseVersion: samplePolicy.version,
      materials: [{ code: 'FLEX', finishesAllowed: ['BASIC'] }],
    });
    expect(
      (
        screen.getByRole('button', {
          name: '다시 활성화 플렉시블',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(screen.queryByText(/허용 후공정에 없어서/)).toBeNull();
  });

  it('재질 비활성화는 영향을 알리는 확인을 거친 뒤 active=false로 저장한다', async () => {
    const calls = fakeBackend({
      [POLICY]: () => json(200, twoActive),
      'PATCH /api/v1/admin/materials': () =>
        json(
          200,
          savedPolicy({
            materials: twoActive.materials.map((m) =>
              m.code === 'FLEX' ? { ...m, active: false } : m,
            ),
          }),
        ),
    });
    await openScreen();
    fireEvent.click(screen.getByRole('button', { name: '비활성화 플렉시블' }));
    const dialog = await screen.findByRole('dialog', {
      name: '‘플렉시블’ 재질을 비활성화할까요?',
    });
    expect(dialog.textContent).toContain('삭제되지는 않고');
    expect(dialog.textContent).toContain('이미 확정된 견적은 유효기간 동안');
    expect(countOf(calls, 'PATCH /api/v1/admin/materials')).toBe(0);

    change(within(dialog).getByLabelText('변경 사유 (선택)'), '단종');
    fireEvent.click(within(dialog).getByRole('button', { name: '비활성화' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodyOf(calls, 'PATCH /api/v1/admin/materials')).toEqual({
      baseVersion: samplePolicy.version,
      changeNote: '단종',
      materials: [{ code: 'FLEX', active: false }],
    });
    expect(screen.getByRole('status').textContent).toContain(
      '‘플렉시블’ 재질을 비활성화했어요.',
    );
    expect(
      screen.getByRole('button', { name: '다시 활성화 플렉시블' }),
    ).toBeTruthy();
  });

  it('필수 후공정은 비활성화 버튼이 막혀 있고 일반 후공정은 확인 뒤 저장된다', async () => {
    const calls = fakeBackend({
      [POLICY]: () => json(200, samplePolicy),
      'PATCH /api/v1/admin/finishes': () =>
        json(
          200,
          savedPolicy({
            finishes: samplePolicy.finishes.map((f) =>
              f.code === 'POLISH' ? { ...f, active: false } : f,
            ),
          }),
        ),
    });
    await openScreen();
    fireEvent.mouseDown(screen.getByRole('tab', { name: '후공정 3개' }));
    await screen.findByRole('list', { name: '후공정 목록' });

    expect(
      (
        screen.getByRole('button', {
          name: '비활성화 기본 후처리',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      screen.getByText('필수 후공정은 비활성화할 수 없어요.'),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '비활성화 연마' }));
    const dialog = await screen.findByRole('dialog', {
      name: '‘연마’ 후공정을 비활성화할까요?',
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '비활성화' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodyOf(calls, 'PATCH /api/v1/admin/finishes')).toEqual({
      baseVersion: samplePolicy.version,
      finishes: [{ code: 'POLISH', active: false }],
    });
  });

  it('서버가 규칙 위반으로 거절하면 확인 창에 사유를 보여 주고 목록은 그대로 둔다', async () => {
    fakeBackend({
      [POLICY]: () => json(200, samplePolicy),
      'PATCH /api/v1/admin/finishes': () =>
        json(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: '정책을 저장할 수 없습니다',
            details: {
              fields: [
                {
                  path: 'finishes.PAINT.active',
                  reason: '필수 후공정은 비활성화할 수 없음',
                },
              ],
            },
          },
        }),
    });
    await openScreen();
    fireEvent.mouseDown(screen.getByRole('tab', { name: '후공정 3개' }));
    await screen.findByRole('list', { name: '후공정 목록' });
    fireEvent.click(screen.getByRole('button', { name: '다시 활성화 도색' }));
    const dialog = await screen.findByRole('dialog', {
      name: '‘도색’ 후공정을 다시 활성화할까요?',
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '활성화' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('필수 후공정은 비활성화할 수 없음');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

describe('후공정 추가 · 편집', () => {
  async function openFinishTab() {
    await openScreen();
    fireEvent.mouseDown(screen.getByRole('tab', { name: '후공정 3개' }));
    await screen.findByRole('list', { name: '후공정 목록' });
  }

  it('후공정을 추가하면 비용 방식 · 비용 · 납기를 숫자로 바꿔 보낸다', async () => {
    const created = {
      code: 'COAT',
      name: '투명 코팅',
      required: false,
      pricingType: 'PER_SURFACE' as const,
      baseKrw: 0,
      krwPerCm2: 20,
      overhangMultiplier: 1,
      leadTimeAddDays: 1,
      active: true,
    };
    const calls = fakeBackend({
      [POLICY]: () => json(200, samplePolicy),
      'POST /api/v1/admin/finishes': () =>
        json(
          201,
          savedPolicy({ finishes: [...samplePolicy.finishes, created] }),
        ),
    });
    await openFinishTab();
    fireEvent.click(screen.getByRole('button', { name: '후공정 추가' }));
    const dialog = await screen.findByRole('dialog', { name: '후공정 추가' });

    change(within(dialog).getByLabelText('코드'), 'coat');
    change(within(dialog).getByLabelText('이름'), '투명 코팅');
    change(within(dialog).getByLabelText('cm²당 비용 (원)'), '20');
    change(within(dialog).getByLabelText('추가 납기 (영업일)'), '1');
    fireEvent.click(within(dialog).getByRole('button', { name: '추가' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodyOf(calls, 'POST /api/v1/admin/finishes')).toEqual({
      baseVersion: samplePolicy.version,
      finishes: [created],
    });
    expect(screen.getByRole('tab', { name: '후공정 4개' })).toBeTruthy();
  });

  it('활성 재질이 있을 때 새 후공정을 필수로 바로 추가하려 하면 막고 이유를 알려 준다', async () => {
    const calls = fakeBackend({ [POLICY]: () => json(200, samplePolicy) });
    await openFinishTab();
    fireEvent.click(screen.getByRole('button', { name: '후공정 추가' }));
    const dialog = await screen.findByRole('dialog', { name: '후공정 추가' });
    change(within(dialog).getByLabelText('코드'), 'coat');
    change(within(dialog).getByLabelText('이름'), '투명 코팅');
    fireEvent.click(
      within(dialog).getByRole('checkbox', { name: '필수 후공정으로 지정' }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: '추가' }));

    expect(
      within(dialog).getByText(
        /필수 없이 추가하고 재질의 허용 후공정에 넣은 뒤/,
      ),
    ).toBeTruthy();
    expect(countOf(calls, 'POST /api/v1/admin/finishes')).toBe(0);
  });

  it('편집은 바꾼 항목만 PATCH로 보낸다', async () => {
    const calls = fakeBackend({
      [POLICY]: () => json(200, samplePolicy),
      'PATCH /api/v1/admin/finishes': () => json(200, savedPolicy({})),
    });
    await openFinishTab();
    fireEvent.click(screen.getByRole('button', { name: '편집 연마' }));
    const dialog = await screen.findByRole('dialog', { name: '후공정 편집' });
    change(within(dialog).getByLabelText('cm²당 비용 (원)'), '18');
    change(within(dialog).getByLabelText('추가 납기 (영업일)'), '2');
    expect(
      within(dialog).getByText('바꾼 항목 2개: cm²당 비용, 추가 납기'),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodyOf(calls, 'PATCH /api/v1/admin/finishes')).toEqual({
      baseVersion: samplePolicy.version,
      finishes: [{ code: 'POLISH', krwPerCm2: 18, leadTimeAddDays: 2 }],
    });
  });
});
