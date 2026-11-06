// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { setAccessToken } from '@/lib/api';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import { samplePolicy } from '../test/sample-policy';
import { MastersScreen } from './masters-screen';

const POLICY = 'GET /api/v1/admin/policy';
const machine = samplePolicy.machineProfiles[0];
const second = { ...machine, code: 'SECOND', name: '두 번째 장비' };
const policy = { ...samplePolicy, machineProfiles: [machine, second] };
beforeEach(() => {
  setAccessToken('test-token');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useSessionStore.setState({ status: 'loading', user: null });
});
async function open(role: 'ADMIN' | 'OPERATOR' = 'ADMIN') {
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
  render(<MastersScreen />);
  const tab = await screen.findByRole('tab', { name: '장비 2개' });
  fireEvent.mouseDown(tab);
  return screen.findByRole('list', { name: '장비 목록' });
}
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

it('기본 장비 비활성화 차단과 운영자 조회 전용을 표시한다', async () => {
  fakeBackend({ [POLICY]: () => json(200, policy) });
  const list = await open('OPERATOR');
  expect(list.textContent).toContain('기본 장비');
  expect(list.textContent).toContain('200 × 125 × 210 mm');
  expect(screen.queryByRole('button', { name: '장비 추가' })).toBeNull();
  expect(within(list).queryByRole('button')).toBeNull();
});

it('코드 경로와 변경 필드·baseVersion·사유로 편집하고 서버 버전을 반영한다', async () => {
  const calls = fakeBackend({
    [POLICY]: () => json(200, policy),
    'PATCH /api/v1/admin/machine-profiles/SECOND': () =>
      json(200, {
        ...policy,
        version: '2026-11-06T02:00:00.000Z',
        machineProfiles: [machine, { ...second, hourlyRateKrw: 13000 }],
      }),
  });
  await open();
  const first = screen.getAllByRole('button', {
    name: `비활성화 ${machine.name}`,
  })[0] as HTMLButtonElement;
  expect(first.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '편집 두 번째 장비' }));
  change('시간당 요금 (원)', '13000');
  change('변경 사유 (선택)', '요금 변경');
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  await screen.findByText(/장비를 수정했어요/);
  expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({
    baseVersion: policy.version,
    changeNote: '요금 변경',
    hourlyRateKrw: 13000,
  });
  expect(screen.getByRole('list', { name: '장비 목록' }).textContent).toContain(
    '13,000원',
  );
});

it('추가는 machineProfile 객체를 보내고 상태 변경은 별도 확인 후 active만 보낸다', async () => {
  const calls = fakeBackend({
    [POLICY]: () => json(200, policy),
    'POST /api/v1/admin/machine-profiles': () => json(201, policy),
    'PATCH /api/v1/admin/machine-profiles/SECOND': () =>
      json(200, {
        ...policy,
        machineProfiles: [machine, { ...second, active: false }],
      }),
  });
  await open();
  fireEvent.click(screen.getByRole('button', { name: '장비 추가' }));
  for (const [label, value] of Object.entries({
    코드: 'new',
    이름: '새 장비',
    '빌드 X (mm)': '100',
    '빌드 Y (mm)': '100',
    '빌드 Z (mm)': '200',
    '설정 시간 (초)': '0',
    '시간당 요금 (원)': '0',
    '지원 레이어 두께 (mm)': '0.05, 0.1',
    '기본 레이어 두께 (mm)': '0.1',
  }))
    change(label, value);
  fireEvent.click(screen.getByRole('button', { name: '추가' }));
  await screen.findByText(/새 장비.*장비를 추가했어요/);
  expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({
    baseVersion: policy.version,
    machineProfile: { code: 'NEW', active: true, layerHeightsMm: [0.05, 0.1] },
  });
  fireEvent.click(
    screen.getByRole('button', { name: `비활성화 ${second.name}` }),
  );
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', {
      name: '비활성화',
    }),
  );
  await screen.findByText(/장비 상태를 변경했어요/);
  expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({
    baseVersion: policy.version,
    active: false,
  });
});

it('400 필드 오류를 연결하고 409 충돌에서는 재조회 뒤 입력을 닫는다', async () => {
  let attempt = 0;
  fakeBackend({
    [POLICY]: () => json(200, policy),
    'PATCH /api/v1/admin/machine-profiles/SECOND': () =>
      ++attempt === 1
        ? json(400, {
            error: {
              code: 'VALIDATION_FAILED',
              message: '입력 확인',
              details: {
                fields: [{ path: 'hourlyRateKrw', reason: '요금 확인 필요' }],
              },
            },
          })
        : apiError(409, 'POLICY_VERSION_CONFLICT'),
  });
  await open();
  fireEvent.click(screen.getByRole('button', { name: '편집 두 번째 장비' }));
  change('시간당 요금 (원)', '13000');
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  await screen.findByText('요금 확인 필요');
  change('시간당 요금 (원)', '14000');
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  fireEvent.click(
    await screen.findByRole('button', { name: '최신 정책 다시 불러오기' }),
  );
  await screen.findByRole('list', { name: '장비 목록' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('기본 장비에서 재질이 고를 두께가 없어지면 필드 오류에 포커스하고 PATCH를 보내지 않는다', async () => {
  const calls = fakeBackend({ [POLICY]: () => json(200, policy) });
  await open();
  fireEvent.click(screen.getByRole('button', { name: `편집 ${machine.name}` }));
  change('지원 레이어 두께 (mm)', '0.2');
  change('기본 레이어 두께 (mm)', '0.2');
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  await screen.findByText(/STD_GREY에서 고를 수 있는 두께가 없어져요/);
  expect(document.activeElement).toBe(
    screen.getByLabelText('지원 레이어 두께 (mm)'),
  );
  expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(0);
  expect(screen.getByRole('dialog')).toBeTruthy();
});
