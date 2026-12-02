// @vitest-environment jsdom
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
import { PricingScreen } from './pricing-screen';

const POLICY = 'GET /api/v1/admin/policy';
const SETTING = 'PATCH /api/v1/admin/settings/ORDER';
const NEXT_VERSION = '2026-11-04T07:00:00.000Z'; // 한국 시간 2026-11-04 16:00
const NAME = '결제 확인 후 자동 제작 대기 수정';
const CHECKBOX = '입금을 확인하면 자동으로 제작 대기로 넘기기';

/** 서버 기본값은 꺼짐(false). 샘플 정책은 켜져 있어 꺼진 정책을 따로 만든다 */
const withOrder = (autoQueue: boolean, version?: string): Policy => ({
  ...samplePolicy,
  ...(version ? { version } : {}),
  settings: {
    ...samplePolicy.settings,
    ORDER: { auto_queue_on_paid: autoQueue },
  },
});
const OFF = withOrder(false);
const ON = withOrder(true);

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
const bodyOf = (calls: BackendCall[]) =>
  calls.find((call) => `${call.method} ${call.path}` === SETTING)?.body;
const countOf = (calls: BackendCall[], key: string) =>
  calls.filter((call) => `${call.method} ${call.path}` === key).length;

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
  return screen.findByRole('region', {
    name: '결제 확인 후 자동 제작 대기',
  });
}

async function openDialog() {
  await openScreen();
  fireEvent.click(screen.getByRole('button', { name: NAME }));
  return screen.findByRole('dialog', { name: NAME });
}

const saveButton = (dialog: HTMLElement) =>
  within(dialog).getByRole('button', { name: '저장' });

describe('결제 확인 후 자동 제작 대기 카드', () => {
  it('꺼져 있으면 사용 안 함과 모든 주문을 운영자가 직접 넘긴다는 안내를 보인다', async () => {
    fakeBackend({ [POLICY]: () => json(200, OFF) });
    const card = await openScreen();
    expect(card.textContent).toContain('자동 제작 대기사용 안 함');
    expect(card.textContent).toContain(
      '모든 주문을 운영자가 직접 제작 대기로 넘겨요.',
    );
  });

  it('켜져 있으면 사용과 자동으로 넘어가는 조건을 보인다', async () => {
    fakeBackend({ [POLICY]: () => json(200, ON) });
    const card = await openScreen();
    expect(card.textContent).toContain('자동 제작 대기사용');
    expect(card.textContent).not.toContain('사용 안 함');
    expect(card.textContent).toContain(
      '아래 조건에 모두 맞는 주문은 입금 확인 때 자동으로 제작 대기로 넘어가요.',
    );
    const text = card.textContent ?? '';
    expect(text).toContain('주문 대금 입금을 확인할 때만 적용돼요');
    expect(text).toContain('재제작 추가 청구 입금에는 적용되지 않아요');
    expect(text).toContain('접수 · 확인 중 상태의 주문이에요');
    expect(text).toContain('주문에 검토 표시');
    expect(text).toContain('운영자 검토를 한 번도 거치지 않은 자동 견적');
  });

  it('운영자는 조회만 할 수 있고 수정 버튼이 없다', async () => {
    fakeBackend({ [POLICY]: () => json(200, ON) });
    await openScreen('OPERATOR');
    expect(
      screen.queryByRole('button', {
        name: '결제 확인 후 자동 제작 대기 수정',
      }),
    ).toBeNull();
  });
});

describe('결제 확인 후 자동 제작 대기 수정', () => {
  it('꺼진 설정을 켜면 바뀐 칸을 안내하고 값 전체를 baseVersion · 변경 사유와 함께 보낸 뒤 새 정책 버전을 반영한다', async () => {
    const calls = fakeBackend({
      [POLICY]: () => json(200, OFF),
      [SETTING]: () => json(200, withOrder(true, NEXT_VERSION)),
    });
    const dialog = await openDialog();

    const box = within(dialog).getByLabelText(CHECKBOX) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect((saveButton(dialog) as HTMLButtonElement).disabled).toBe(true);
    expect(within(dialog).getByText('아직 바꾼 내용이 없어요.')).toBeTruthy();

    fireEvent.click(box);
    fireEvent.change(within(dialog).getByLabelText('변경 사유 (선택)'), {
      target: { value: '입금 확인 뒤 바로 제작' },
    });
    expect(
      within(dialog).getByText('바꾼 항목 1개: 결제 확인 후 자동 제작 대기'),
    ).toBeTruthy();
    fireEvent.click(saveButton(dialog));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodyOf(calls)).toEqual({
      baseVersion: OFF.version,
      changeNote: '입금 확인 뒤 바로 제작',
      value: { auto_queue_on_paid: true },
    });
    expect(screen.getByRole('status').textContent).toContain(
      '결제 확인 후 자동 제작 대기 설정을 수정했어요. 정책 버전 2026-11-04 16:00으로 저장했고',
    );
    expect(
      screen.getByRole('region', { name: '결제 확인 후 자동 제작 대기' })
        .textContent,
    ).toContain('자동 제작 대기사용');
  });

  it('켜진 설정을 끈다', async () => {
    const calls = fakeBackend({
      [POLICY]: () => json(200, ON),
      [SETTING]: () => json(200, withOrder(false, NEXT_VERSION)),
    });
    const dialog = await openDialog();
    const box = within(dialog).getByLabelText(CHECKBOX) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    fireEvent.click(saveButton(dialog));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodyOf(calls)).toEqual({
      baseVersion: ON.version,
      value: { auto_queue_on_paid: false },
    });
    expect(
      screen.getByRole('region', { name: '결제 확인 후 자동 제작 대기' })
        .textContent,
    ).toContain('사용 안 함');
  });

  it('켰다가 다시 꺼서 처음과 같아지면 저장할 수 없다', async () => {
    fakeBackend({ [POLICY]: () => json(200, OFF) });
    const dialog = await openDialog();
    const box = within(dialog).getByLabelText(CHECKBOX);
    fireEvent.click(box);
    expect((saveButton(dialog) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(box);
    expect((saveButton(dialog) as HTMLButtonElement).disabled).toBe(true);
  });

  it('대화상자에 자동으로 넘어가는 조건을 입력 전에 안내한다', async () => {
    fakeBackend({ [POLICY]: () => json(200, OFF) });
    const dialog = await openDialog();
    expect(dialog.textContent).toContain(
      '이미 입금이 확인된 주문은 바뀌지 않아요',
    );
    expect(dialog.textContent).toContain('접수 · 확인 중 상태의 주문이에요');
    expect(dialog.textContent).toContain(
      '운영자 검토를 한 번도 거치지 않은 자동 견적',
    );
  });

  it('취소하면 서버에 아무것도 보내지 않고 닫는다', async () => {
    const calls = fakeBackend({ [POLICY]: () => json(200, OFF) });
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByLabelText(CHECKBOX));
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });

  it('다른 관리자가 먼저 저장했으면(409) 안내하고, 최신 정책을 다시 불러오면 닫고 새 값을 보인다', async () => {
    let reloaded = false;
    const calls = fakeBackend({
      [POLICY]: () => json(200, reloaded ? withOrder(true, NEXT_VERSION) : OFF),
      [SETTING]: () => apiError(409, 'POLICY_VERSION_CONFLICT'),
    });
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByLabelText(CHECKBOX));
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
        screen.getByRole('region', { name: '결제 확인 후 자동 제작 대기' })
          .textContent,
      ).toContain('자동 제작 대기사용'),
    );
    expect(countOf(calls, POLICY)).toBe(2);
    expect(screen.getByRole('status').textContent).toContain(
      '최신 정책을 다시 불러왔어요',
    );
  });

  it('서버가 400으로 거절하면 입력 칸에 사유를 붙인다', async () => {
    fakeBackend({
      [POLICY]: () => json(200, OFF),
      [SETTING]: () =>
        json(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'x',
            details: {
              fields: [
                {
                  path: 'value.auto_queue_on_paid',
                  reason: '서버가 본 자동 제작 대기 오류',
                },
              ],
            },
          },
        }),
    });
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByLabelText(CHECKBOX));
    fireEvent.click(saveButton(dialog));
    expect(
      await within(dialog).findByText('서버가 본 자동 제작 대기 오류'),
    ).toBeTruthy();
  });

  it('권한이 없으면(403) 대화상자 안에 알린다', async () => {
    fakeBackend({
      [POLICY]: () => json(200, OFF),
      [SETTING]: () => apiError(403, 'FORBIDDEN'),
    });
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByLabelText(CHECKBOX));
    fireEvent.click(saveButton(dialog));
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      '정책을 수정할 권한이 없어요',
    );
  });

  it('저장하는 동안에는 저장 · 취소가 막혀 같은 저장을 두 번 보내지 않는다', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls = fakeBackend({
      [POLICY]: () => json(200, OFF),
      [SETTING]: async () => {
        await gate;
        return json(200, withOrder(true, NEXT_VERSION));
      },
    });
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByLabelText(CHECKBOX));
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
    fireEvent.submit(dialog.querySelector('form')!); // NOSONAR: 단언을 빼면 tsc 오류(TS2345)가 나서 유지한다(결정 D5 ①)
    expect(countOf(calls, SETTING)).toBe(1);

    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(countOf(calls, SETTING)).toBe(1);
  });
});
