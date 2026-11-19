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
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { setAccessToken } from '@/lib/api';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import type { PolicyVersion, PolicyVersions } from '../api/policy-history-api';
import { samplePolicy } from '../test/sample-policy';
import { PolicyHistory } from './policy-history';
import { PricingScreen } from './pricing-screen';
import { MastersScreen } from './masters-screen';

const LIST = 'GET /api/v1/admin/pricing-policies';
const POLICY = 'GET /api/v1/admin/policy';
const OLD = '2026-10-20T01:02:03.000Z';
const current: PolicyVersion = { ...samplePolicy, status: 'ACTIVE' };
const old: PolicyVersion = {
  ...samplePolicy,
  status: 'RETIRED',
  version: OLD,
  changeNote: '이전 단가',
  materials: samplePolicy.materials.map((m) => ({
    ...m,
    name: `과거 ${m.name}`,
    pricePerCm3Krw: 123,
  })),
};
const row = (p: PolicyVersion): PolicyVersions['items'][number] => ({
  version: p.version,
  status: p.status,
  changeNote: p.changeNote,
  effectiveFrom: p.effectiveFrom,
  publishedBy:
    p.status === 'ACTIVE' ? { publicId: 'usr_1', name: '정책 담당자' } : null,
});
const list: PolicyVersions = {
  items: [row(current), row(old)],
  page: 1,
  size: 20,
  total: 2,
};
const route = (version: string) =>
  `GET /api/v1/admin/pricing-policies/${encodeURIComponent(version)}`;
const select = (version: string) =>
  fireEvent.click(screen.getByRole('button', { name: `${version} 상세 보기` }));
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
beforeEach(() => {
  setAccessToken('test-token');
  signIn('ADMIN');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('목록의 현재·과거 상태와 변경 정보를 표시하고 원본 버전 문자열을 URL 인코딩한다', async () => {
  const calls = fakeBackend({
    [LIST]: () => json(200, list),
    [route(OLD)]: () => json(200, old),
  });
  render(<PolicyHistory />);
  expect(screen.getByRole('status').textContent).toContain('불러오는 중');
  const items = await screen.findByRole('list', { name: '정책 버전 목록' });
  expect(items.textContent).toContain('현재 정책');
  expect(items.textContent).toContain('과거 정책');
  expect(items.textContent).toContain('정책 담당자');
  expect(items.textContent).toContain('정보 없음');
  expect(calls[0].path).toBe('/api/v1/admin/pricing-policies?page=1&size=20');
  select(OLD);
  await within(
    screen.getByRole('region', { name: '선택 버전 스냅샷' }),
  ).findByText('읽기 전용');
  expect(calls[1].path).toBe(
    `/api/v1/admin/pricing-policies/${encodeURIComponent(OLD)}`,
  );
  expect(calls.every((c) => c.method === 'GET')).toBe(true);
});

it('스냅샷은 과거 마스터와 모든 설정을 조회만 하고 현재 마스터를 섞지 않는다', async () => {
  fakeBackend({
    [LIST]: () => json(200, list),
    [route(OLD)]: () => json(200, old),
  });
  render(<PolicyHistory />);
  await screen.findByRole('list', { name: '정책 버전 목록' });
  select(OLD);
  const detail = within(
    screen.getByRole('region', { name: '선택 버전 스냅샷' }),
  );
  await detail.findByText('읽기 전용');
  fireEvent.click(detail.getByText('재질 2개'));
  expect(detail.getByRole('list', { name: '재질 목록' }).textContent).toContain(
    '과거 스탠다드 그레이',
  );
  expect(detail.getByRole('list', { name: '재질 목록' }).textContent).toContain(
    '123원',
  );
  expect(detail.queryByRole('button')).toBeNull();
  expect(detail.queryByRole('textbox')).toBeNull();
  fireEvent.click(detail.getByText('검토 조건 · DFM · 주문 설정'));
  expect(detail.getByText('레진 탱크 용량')).toBeTruthy();
  expect(detail.getByText('DFM 최소 벽 두께')).toBeTruthy();
  expect(detail.getByText('결제 확인 후 자동 제작 대기')).toBeTruthy();
});

it('페이지 이동은 page·size를 보내고 새로고침은 첫 페이지에서 최신 목록을 받는다', async () => {
  const calls = fakeBackend({
    [LIST]: ({ path }) =>
      json(200, {
        ...list,
        page: path.includes('page=2') ? 2 : 1,
        total: 21,
      }),
  });
  render(<PolicyHistory />);
  await screen.findByRole('list', { name: '정책 버전 목록' });
  fireEvent.click(screen.getByRole('button', { name: '다음 이력 페이지' }));
  await screen.findByText('2 / 2 페이지 · 총 21개');
  expect(calls[1].path).toContain('page=2&size=20');
  fireEvent.click(screen.getByRole('button', { name: '이력 새로고침' }));
  await screen.findByText('1 / 2 페이지 · 총 21개');
  expect(calls.at(-1)?.path).toContain('page=1&size=20');
});

it('목록 없음과 목록 실패·재시도를 처리한다', async () => {
  let attempts = 0;
  fakeBackend({
    [LIST]: () =>
      ++attempts === 1
        ? apiError(500, 'INTERNAL_ERROR')
        : json(200, { ...list, items: [], total: 0 }),
  });
  render(<PolicyHistory />);
  fireEvent.click(
    await screen.findByRole('button', { name: '이력 다시 시도' }),
  );
  await screen.findByText('등록된 정책 버전이 없어요.');
});

it.each([404, 500])(
  '상세 %s 실패를 안내하고 선택 버전만 다시 조회한다',
  async (status) => {
    let attempts = 0;
    const calls = fakeBackend({
      [LIST]: () => json(200, list),
      [route(OLD)]: () =>
        ++attempts === 1 ? apiError(status, 'NOT_FOUND') : json(200, old),
    });
    render(<PolicyHistory />);
    await screen.findByRole('list', { name: '정책 버전 목록' });
    select(OLD);
    await screen.findByText(
      status === 404
        ? '선택한 정책 버전을 찾을 수 없어요.'
        : '선택한 정책 버전을 불러오지 못했어요.',
    );
    fireEvent.click(
      screen.getByRole('button', { name: '선택 버전 다시 시도' }),
    );
    await screen.findByText('읽기 전용');
    expect(calls).toHaveLength(3);
  },
);

it('늦게 끝난 이전 버전 요청이 새 선택의 스냅샷을 덮어쓰지 않는다', async () => {
  let finishOld!: (response: Response) => void;
  fakeBackend({
    [LIST]: () => json(200, list),
    [route(OLD)]: () =>
      new Promise<Response>((resolve) => {
        finishOld = resolve;
      }),
    [route(current.version)]: () => json(200, current),
  });
  render(<PolicyHistory />);
  await screen.findByRole('list', { name: '정책 버전 목록' });
  select(OLD);
  await waitFor(() => expect(finishOld).toBeTypeOf('function'));
  select(current.version);
  await screen.findByText('읽기 전용');
  finishOld(json(200, old));
  await waitFor(() => {
    const detail = screen.getByRole('region', { name: '선택 버전 스냅샷' });
    expect(detail.textContent).toContain(current.version);
    expect(detail.textContent).toContain('현재 정책');
    expect(detail.textContent).not.toContain('과거 정책');
  });
});

it('OPERATOR는 이력 진입과 조회만 가능하다', async () => {
  signIn('OPERATOR');
  const calls = fakeBackend({
    [POLICY]: () => json(200, samplePolicy),
    [LIST]: () => json(200, list),
    [route(OLD)]: () => json(200, old),
  });
  render(<PricingScreen />);
  await screen.findByRole('region', { name: '견적 단가 · 판매 조건' });
  fireEvent.click(screen.getByRole('button', { name: '정책 버전 이력' }));
  await screen.findByRole('list', { name: '정책 버전 목록' });
  select(OLD);
  await screen.findByText('읽기 전용');
  expect(screen.queryByRole('button', { name: /수정/ })).toBeNull();
  expect(calls.every((c) => c.method === 'GET')).toBe(true);
});

it('재질 관리에서 OPERATOR도 단가 정책·이력 링크로 진입한다', async () => {
  signIn('OPERATOR');
  fakeBackend({ [POLICY]: () => json(200, samplePolicy) });
  render(<MastersScreen />);
  expect(
    screen
      .getByRole('link', { name: '단가 정책 · 버전 이력' })
      .getAttribute('href'),
  ).toBe('/backoffice/admin/pricing-policies');
  await screen.findByRole('list', { name: '재질 목록' });
});

it('현재 설정 저장 후 이력을 다시 조회하고 새 버전을 선택할 수 있다', async () => {
  const next = { ...samplePolicy, version: '2026-11-06T05:00:00.000Z' };
  let saved = false;
  const calls = fakeBackend({
    [POLICY]: () => json(200, samplePolicy),
    [LIST]: () =>
      json(
        200,
        saved
          ? {
              ...list,
              items: [
                row({ ...next, status: 'ACTIVE' }),
                { ...row(current), status: 'RETIRED' },
              ],
            }
          : list,
      ),
    'PATCH /api/v1/admin/settings/RAG': () => {
      saved = true;
      return json(200, next);
    },
    [route(next.version)]: () => json(200, { ...next, status: 'ACTIVE' }),
  });
  render(<PricingScreen />);
  await screen.findByRole('region', { name: '이력 보정' });
  fireEvent.click(screen.getByRole('button', { name: '정책 버전 이력' }));
  await screen.findByRole('list', { name: '정책 버전 목록' });
  fireEvent.click(screen.getByRole('button', { name: '이력 보정 수정' }));
  fireEvent.change(screen.getByLabelText('참고할 이력 수 (건)'), {
    target: { value: '6' },
  });
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  await screen.findByRole('button', { name: `${next.version} 상세 보기` });
  select(next.version);
  await screen.findByText('읽기 전용');
  expect(
    calls.filter((c) => c.path.startsWith('/api/v1/admin/pricing-policies?')),
  ).toHaveLength(2);
});

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <p>권한 오류 경계</p> : this.props.children;
  }
}
it.each([
  ['list', 401],
  ['list', 403],
  ['detail', 401],
  ['detail', 403],
] as const)(
  '%s의 %s를 백오피스 오류 경계로 전달한다',
  async (scope, status) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fakeBackend({
      [LIST]: () =>
        scope === 'list' ? apiError(status, 'AUTH_ERROR') : json(200, list),
      [route(OLD)]: () => apiError(status, 'AUTH_ERROR'),
    });
    render(
      <Boundary>
        <PolicyHistory />
      </Boundary>,
    );
    if (scope === 'detail') {
      await screen.findByRole('list', { name: '정책 버전 목록' });
      select(OLD);
    }
    await screen.findByText('권한 오류 경계');
  },
);
