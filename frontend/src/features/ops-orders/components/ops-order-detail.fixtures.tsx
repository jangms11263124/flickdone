import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import OpsOrderDetailPage from '@/app/backoffice/(console)/ops/orders/[orderNo]/page';
import type {
  OrderDetail,
  OrderPayment,
} from '@/features/orders/api/order-detail-api';
import { CATALOG } from '@/features/orders/utils/test-order';
import { statusEvent } from '@/features/order-timeline/utils/test-status-events';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
  type BackendCall,
} from '@/lib/api/test-backend';

/**
 * 운영 주문 상세 화면(ops-orders) 시험이 같이 쓰는 준비 · 흐름 도우미.
 * `vi.mock('next/navigation')`은 호이스팅되므로 각 시험 파일에 그대로 둔다.
 */

export const ORDER_NO = 'ORD-261020-0003';
export const PATH = `/api/v1/orders/${ORDER_NO}`;
export const customer = {
  publicId: 'c0ffee00-0000-4000-8000-000000000001',
  name: '김고객',
  email: 'kim@example.com',
  phone: '010-1234-5678',
};
export const pageBody = <T,>(items: T[]) =>
  json(200, { items, page: 1, size: 100, total: items.length });

/** 시험마다 토큰과 주문번호를 맞추고, 끝나면 화면 · 가짜 fetch · 가짜 함수를 되돌린다 */
export function resetBetweenTests(navigation: { orderNo: string }) {
  beforeEach(() => {
    setAccessToken('test-token');
    navigation.orderNo = ORDER_NO;
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
}

type Handler = (call: BackendCall) => Response | Promise<Response>;
type StatusEvent = ReturnType<typeof statusEvent>;

/**
 * 운영 주문 상세가 읽는 조회(주문 · 상태 이력 · 결제 내역 · 재료 · 후가공)와 쓰기 경로를 가진 가짜 백엔드.
 * 조회는 부를 때마다 지금 값을 돌려주므로, 쓰기 처리에서 상태를 바꾸면 다시 받은 화면이 달라진다
 */
export function detailBackend(
  read: {
    order: () => OrderDetail;
    payments?: () => OrderPayment[];
    events?: () => StatusEvent[] | undefined;
  },
  writes: Record<string, Handler> = {},
): BackendCall[] {
  return fakeBackend({
    [`GET ${PATH}`]: () => json(200, read.order()),
    [`GET ${PATH}/status-events`]: () =>
      pageBody(read.events?.() ?? [statusEvent(1)]),
    [`GET ${PATH}/payments`]: () => pageBody(read.payments?.() ?? []),
    'GET /api/v1/materials': () => json(200, CATALOG.materials),
    'GET /api/v1/finishes': () => json(200, CATALOG.finishes),
    ...writes,
  });
}

/** 운영 주문 상세를 그리고 주문 요약과 기다릴 문구(대개 결제 내역)가 나올 때까지 기다린다 */
export async function renderDetailPage(waitText: string) {
  render(<OpsOrderDetailPage />);
  await screen.findByRole('region', { name: '주문 요약' });
  await screen.findByText(waitText);
}

export const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });

/** 다른 탭에 갔다가 5초 넘게 지난 뒤 돌아온다 (조용한 재조회) */
export const returnToTab = async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6_000);
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await settle();
};

/** 다음 조회부터 주문 상세만 실패하게 한다. 결제 내역 · 상태 이력은 주어진 값으로 답한다 */
export function failDetailFromNow(read: {
  order: () => OrderDetail;
  payments: () => OrderPayment[];
}) {
  vi.stubGlobal('fetch', async (input: string) => {
    const { pathname } = new URL(input, 'http://localhost');
    if (pathname === PATH) return apiError(500, 'INTERNAL_ERROR');
    if (pathname.endsWith('/payments')) return pageBody(read.payments());
    if (pathname.endsWith('/status-events')) return pageBody([]);
    return json(200, read.order());
  });
}

/** 버튼이 보이다가, 주문 상세를 다시 받다 실패해 최신이 아니게 되면 숨는다 */
export async function expectHiddenWhenDetailStale(
  trigger: () => HTMLElement | null,
  read: { order: () => OrderDetail; payments: () => OrderPayment[] },
) {
  expect(trigger()).not.toBeNull();
  failDetailFromNow(read);
  await returnToTab();
  await screen.findByText(/최신 주문 정보를 확인하지 못했어요/);
  expect(trigger()).toBeNull();
}

/** 주문 처리 카드. 없을 수도 있다 */
export const actionCard = () =>
  screen.queryByRole('region', { name: '주문 처리' });
/** 주문 처리 카드. 카드가 없으면 실패한다 */
export const getActionCard = () =>
  screen.getByRole('region', { name: '주문 처리' });
/** 주문 처리 카드 안에서 찾는다. 카드가 없으면 실패한다 */
export const inActionCard = () => within(getActionCard());
/** 결제 카드 */
export const paymentCard = () => screen.getByRole('region', { name: '결제' });

/** 대화상자 안의 폼 */
export function formIn(dialog: HTMLElement): HTMLFormElement {
  const form = dialog.querySelector('form');
  if (!form) throw new Error('대화상자에 폼이 없어요');
  return form;
}

export const waitForDialogClosed = () =>
  waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

/** 보낸 요청들의 Idempotency-Key */
export const idempotencyKeys = (sent: BackendCall[]) =>
  sent.map((call) => call.headers.get('Idempotency-Key'));

/** 성공 뒤 주문 · 결제 내역 · 상태 이력을 한 번씩 다시 받았다 */
export const expectRefetchedAll = (calls: BackendCall[]) =>
  waitFor(() => {
    expect(countCalls(calls, `GET ${PATH}`)).toBe(2);
    expect(countCalls(calls, `GET ${PATH}/payments`)).toBe(2);
    expect(countCalls(calls, `GET ${PATH}/status-events`)).toBe(2);
  });

/** 쓰기 요청 처리. 처음에는 fail로 답하고, recover() 뒤에는 ok로 답한다 */
export function failingUntilRecovered<Args extends unknown[]>(
  fail: () => Response,
  ok: (...args: Args) => Response | Promise<Response>,
) {
  let failing = true;
  return {
    handle: (...args: Args) => (failing ? fail() : ok(...args)),
    recover: () => {
      failing = false;
    },
  };
}

/** 연결이 끊긴 것처럼 fetch가 실패한다 */
export const disconnected = (): Response => {
  throw new TypeError('Failed to fetch');
};

/** 쓰기 처리를 release() 전까지 붙잡는다 */
export function holdUntilReleased() {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release: () => release() };
}

/** 대화상자 하나를 다루는 데 필요한 것: 대화상자, 보내기, 보낸 쓰기 요청 */
export type DialogFlow = {
  dialog: () => HTMLElement;
  submit: () => void;
  sent: () => BackendCall[];
};

/**
 * 요청 중에는 보내기 버튼이 잠기고(문구가 바뀐다), 폼을 또 보내거나 Esc로 닫으려 해도 요청은 하나이고 대화상자는 남는다.
 * 붙잡은 요청을 놓으면 닫히고, 그래도 요청은 하나다
 */
export async function expectLockedWhilePending(
  flow: DialogFlow,
  options: { loadingText: string; cancelLocked: boolean; release: () => void },
) {
  const button = await within(flow.dialog()).findByRole('button', {
    name: options.loadingText,
  });
  expect(button.hasAttribute('disabled')).toBe(true);
  if (options.cancelLocked) {
    expect(
      within(flow.dialog())
        .getByRole('button', { name: '취소' })
        .hasAttribute('disabled'),
    ).toBe(true);
  }
  fireEvent.submit(formIn(flow.dialog()));
  fireEvent.keyDown(flow.dialog(), { key: 'Escape' });
  expect(screen.queryByRole('dialog')).not.toBeNull();
  expect(flow.sent()).toHaveLength(1);

  options.release();
  await waitForDialogClosed();
  expect(flow.sent()).toHaveLength(1);
}

/**
 * 연결이 끊기면 열어 둔 채 알리고 처리 여부를 보려고 다시 받는다.
 * 같은 입력으로 다시 보내면 같은 키(서버가 처리했다면 중복 없이 같은 응답), 입력을 고치면(edit) 새 키로 보낸다
 */
export async function expectNetworkRetryKeys(
  flow: DialogFlow,
  calls: BackendCall[],
  options: { edit: () => void; reconnect: () => void },
) {
  const alert = await within(flow.dialog()).findByRole('alert');
  expect(alert.textContent).toContain('서버에 연결할 수 없어요.');
  await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));

  flow.submit();
  await within(flow.dialog()).findByRole('alert');
  await waitFor(() => expect(flow.sent()).toHaveLength(2));
  options.edit();
  options.reconnect();
  flow.submit();
  await waitForDialogClosed();
  expectSameKeyThenNewKey(flow.sent());
}

/** 세 번 보냈다: 두 번째는 첫 번째와 같은 키(같은 입력 다시 보내기), 세 번째는 새 키(입력을 고쳤다) */
export function expectSameKeyThenNewKey(sent: BackendCall[]) {
  const keys = idempotencyKeys(sent);
  expect(keys).toHaveLength(3);
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
}

/**
 * 첫 요청이 실패해 대화상자 안에 알린 뒤 같은 입력을 다시 보낸다. 서버 오류(5xx)면 같은 키(sameKey),
 * 서버가 분명히 거절했으면 새 키로 보낸다
 */
export async function expectResendKey(
  flow: DialogFlow,
  options: { recover: () => void; sameKey: boolean; alertText?: string },
) {
  const alert = await within(flow.dialog()).findByRole('alert');
  if (options.alertText !== undefined) {
    expect(alert.textContent).toBe(options.alertText);
  }
  options.recover();
  flow.submit();
  await waitForDialogClosed();

  const keys = idempotencyKeys(flow.sent());
  expect(keys).toHaveLength(2);
  if (options.sameKey) expect(keys[1]).toBe(keys[0]);
  else expect(keys[1]).not.toBe(keys[0]);
}

/** 대화상자 안에 거절 이유를 알리고, 주문은 다시 받지 않는다 */
export async function expectAlertInDialog(
  dialog: () => HTMLElement,
  calls: BackendCall[],
  message: string,
) {
  const alert = await within(dialog()).findByRole('alert');
  expect(alert.textContent).toBe(message);
  expect(countCalls(calls, `GET ${PATH}`)).toBe(1);
}

/**
 * 다시 눌러도 같은 결과라 대화상자를 닫고 카드에 이유를 알린 뒤 최신 내용을 받는다.
 * newRow가 있으면 다시 받은 결제 내역에 그 줄이 보이고, 연 버튼(trigger)은 사라진다
 */
export async function expectClosedWithNotice(
  calls: BackendCall[],
  options: {
    message: string;
    trigger: () => HTMLElement | null;
    newRow?: string;
  },
) {
  await waitForDialogClosed();
  expect(screen.getByText(options.message)).toBeTruthy();
  await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
  if (options.newRow === undefined) {
    await waitFor(() => expect(options.trigger()).toBeNull());
    return;
  }
  await screen.findByText(options.newRow);
  expect(options.trigger()).toBeNull();
}

/** 실패해 알린 뒤 취소하고 다시 열면 이전 오류는 지워진다 */
export async function expectReopenClearsAlert(
  dialog: () => HTMLElement,
  reopen: () => Promise<unknown>,
) {
  await within(dialog()).findByRole('alert');
  fireEvent.click(within(dialog()).getByRole('button', { name: '취소' }));
  await waitForDialogClosed();
  await reopen();
  expect(within(dialog()).queryByRole('alert')).toBeNull();
}

/** 쓰기 요청 처리. 가짜 백엔드의 상태(state)를 바꿀 수 있다 */
export type Write<S> = (
  call: BackendCall,
  state: S,
) => Response | Promise<Response>;

/** 결제 카드의 금액 기록 대화상자(입금 확인 · 환불 완료 기록) 시험 도우미를 만든다 */
export function moneyDialog<S extends { order: OrderDetail }>(spec: {
  /** 결제 카드의 여는 버튼 */
  trigger: string;
  /** 대화상자 제목 */
  title: string;
  /** 보내기 버튼 */
  submit: string;
  /** 쓰기 요청 `POST 경로` */
  route: string;
  /** 칸 이름 */
  labels: { amount: string; method: string; at: string };
  /** 올바른 입력의 기본값 (시각은 고정) */
  valid: { amount: string; at: string };
  /** 화면을 그린 뒤 기다릴 결제 카드 문구 */
  loadedText: string;
  /** 가짜 백엔드를 준비한다. 쓰기 요청은 write로 답한다 (시험 파일의 setup) */
  arrange: (
    initial: Partial<OrderDetail>,
    write: Write<S>,
  ) => { calls: BackendCall[] };
  /** 성공 응답 */
  ok: Write<S>;
}) {
  const triggerIn = () =>
    within(paymentCard()).queryByRole('button', { name: spec.trigger });
  const trigger = () =>
    within(paymentCard()).getByRole('button', { name: spec.trigger });
  const dialog = () => screen.getByRole('dialog', { name: spec.title });
  const field = (label: string) =>
    within(dialog()).getByLabelText<HTMLInputElement>(label);
  const posts = (calls: BackendCall[]) =>
    calls.filter((call) => `${call.method} ${call.path}` === spec.route);
  const loaded = () => renderDetailPage(spec.loadedText);
  async function openDialog() {
    await loaded();
    fireEvent.click(trigger());
    await screen.findByRole('dialog', { name: spec.title });
  }
  const fill = (label: string, value: string) =>
    fireEvent.change(field(label), { target: { value } });
  const submit = () =>
    fireEvent.click(
      within(dialog()).getByRole('button', { name: spec.submit }),
    );
  /** 올바른 입력을 채운다 (시각은 고정) */
  function fillValid(patch: { amount?: string; method?: string } = {}) {
    fill(spec.labels.amount, patch.amount ?? spec.valid.amount);
    fill(spec.labels.method, patch.method ?? '계좌이체');
    fill(spec.labels.at, spec.valid.at);
  }
  const flow = (calls: BackendCall[]): DialogFlow => ({
    dialog,
    submit,
    sent: () => posts(calls),
  });
  /** 대화상자를 열어 올바른 입력(바꿀 값 · 메모 포함)을 채워 보낸다 */
  async function openAndSubmitValid(
    patch: { amount?: string; method?: string } = {},
    memo?: string,
  ) {
    await openDialog();
    fillValid(patch);
    if (memo !== undefined) fill('메모 (선택)', memo);
    submit();
  }
  /** 쓰기 요청을 write로 답하게 준비하고, 올바른 입력을 채워 보낸다 */
  async function submitWith(write: Write<S>) {
    const { calls } = spec.arrange({}, write);
    await openAndSubmitValid();
    return calls;
  }
  const forbidden = () => apiError(403, 'FORBIDDEN');

  return {
    triggerIn,
    trigger,
    dialog,
    field,
    posts,
    loaded,
    openDialog,
    fill,
    submit,
    fillValid,
    flow,
    /** 올바른 입력을 채워 보낸다 */
    openAndSubmitValid,
    /** 입력이 틀리면 요청 없이 칸마다 알려 주고 첫 오류 칸(금액)으로 포커스를 옮긴다 */
    expectRejectedLocally(
      calls: BackendCall[],
      inputs: [label: string, value: string][],
      messages: string[],
    ) {
      for (const [label, value] of inputs) fill(label, value);
      submit();
      const text = dialog().textContent;
      for (const message of messages) expect(text).toContain(message);
      expect(document.activeElement).toBe(field(spec.labels.amount));
      expect(posts(calls)).toHaveLength(0);
    },
    /** 연 대화상자가 안내 문구와 칸 기본값을 보이고, 첫 입력(금액)에 포커스가 있다 */
    expectOpened(
      texts: string[],
      values: [label: string, value: string | RegExp][],
    ) {
      const box = dialog();
      for (const text of texts) expect(box.textContent).toContain(text);
      for (const [label, value] of values) {
        if (typeof value === 'string') expect(field(label).value).toBe(value);
        else expect(field(label).value).toMatch(value);
      }
      expect(document.activeElement).toBe(field(spec.labels.amount));
    },
    /** 취소하면 닫히고, 다시 열면 입력이 비워진다 */
    async expectCancelResets() {
      fill(spec.labels.amount, '123');
      fireEvent.click(within(dialog()).getByRole('button', { name: '취소' }));
      await waitForDialogClosed();

      fireEvent.click(trigger());
      await screen.findByRole('dialog');
      expect(field(spec.labels.amount).value).toBe('');
    },
    /** 본문과 Idempotency-Key로 한 번 보내고, 닫은 뒤 성공 안내와 함께 주문 · 결제 · 이력을 다시 받는다 */
    async expectRecorded(
      calls: BackendCall[],
      expected: { body: unknown; successText: string; newRow: string },
    ) {
      await waitForDialogClosed();
      const [post] = posts(calls);
      expect(post?.body).toEqual(expected.body);
      expect(post?.headers.get('Idempotency-Key')).toBeTruthy();
      expect(posts(calls)).toHaveLength(1);

      expect(screen.getByText(expected.successText)).toBeTruthy();
      await expectRefetchedAll(calls);
      // 새 내역이 보이고 연 버튼은 더 이상 없다
      await screen.findByText(expected.newRow);
      expect(triggerIn()).toBeNull();
    },
    /**
     * 금액이 달라도 그대로 보내고, 서버가 다르다고 하면(400) 금액 칸에 알린 뒤 열어 둔다.
     * 입력은 그대로이고 주문은 바뀐 것이 없어 다시 받지 않는다. 고친 다음 시도는 새 키로 보낸다
     */
    async expectMismatchThenNewKey(
      calls: BackendCall[],
      options: {
        wrong: string;
        sentBody: Record<string, unknown>;
        message: string;
        right: string;
      },
    ) {
      await openDialog();
      fillValid({ amount: options.wrong });
      submit();

      await within(dialog()).findByText(options.message);
      expect(posts(calls)[0]?.body).toMatchObject(options.sentBody);
      expect(field(spec.labels.amount).value).toBe(options.wrong);
      expect(countCalls(calls, `GET ${PATH}`)).toBe(1);

      fill(spec.labels.amount, options.right);
      submit();
      await waitForDialogClosed();
      const keys = idempotencyKeys(posts(calls));
      expect(keys).toHaveLength(2);
      expect(keys[0]).not.toBe(keys[1]);
    },
    /** 메모를 비우면 메모 없이 보낸다 */
    async expectSentWithoutMemo() {
      const calls = await submitWith(spec.ok);
      await waitFor(() => expect(posts(calls)).toHaveLength(1));
      expect(posts(calls)[0]?.body).not.toHaveProperty('memo');
    },
    /** 요청 중에는 버튼이 잠기고(loadingText) 중복 요청 · 닫기가 막힌다. cancelLocked면 취소도 잠긴다 */
    async expectLockedWhilePending(loadingText: string, cancelLocked: boolean) {
      const { gate, release } = holdUntilReleased();
      const calls = await submitWith(async (call, state) => {
        await gate;
        return spec.ok(call, state);
      });
      await expectLockedWhilePending(flow(calls), {
        loadingText,
        cancelLocked,
        release,
      });
    },
    /** 취소 · 반려된 주문(409)이면 닫고 message로 안내하며 최신 내용을 받는다 */
    async expectClosedWhenCancelled(message: string) {
      const calls = await submitWith((_call, state) => {
        state.order = { ...state.order, status: 'CANCELLED' };
        return apiError(409, 'INVALID_STATUS_TRANSITION');
      });
      await expectClosedWithNotice(calls, { message, trigger: triggerIn });
    },
    /** 권한이 없으면(403) 대화상자 안에 message로 알리고 주문은 다시 받지 않는다 */
    async expectForbiddenAlert(message: string) {
      const calls = await submitWith(forbidden);
      await expectAlertInDialog(dialog, calls, message);
    },
    /** 연결이 끊기면 열어 둔 채 알리고 다시 받는다. 같은 입력은 같은 키로, 고친 입력(edit)은 새 키로 보낸다 */
    async expectNetworkRetryKeys(edit: () => void) {
      const server = failingUntilRecovered(disconnected, spec.ok);
      const calls = await submitWith(server.handle);
      await expectNetworkRetryKeys(flow(calls), calls, {
        edit,
        reconnect: server.recover,
      });
    },
    /** 서버 오류(5xx) 뒤에는 같은 키로 다시 보낸다. alertText가 있으면 일반 문구도 확인한다 */
    async expectServerErrorSameKey(alertText?: string) {
      const server = failingUntilRecovered(
        () => apiError(500, 'INTERNAL_ERROR'),
        spec.ok,
      );
      const calls = await submitWith(server.handle);
      await expectResendKey(flow(calls), {
        recover: server.recover,
        sameKey: true,
        alertText,
      });
    },
    /** 서버가 분명히 거절한(403) 뒤 같은 입력을 다시 보내면 새 키로 보낸다 */
    async expectDeniedNewKey() {
      const server = failingUntilRecovered(forbidden, spec.ok);
      const calls = await submitWith(server.handle);
      await expectResendKey(flow(calls), {
        recover: server.recover,
        sameKey: false,
      });
    },
    /** 실패 뒤 다시 열면 이전 오류는 지워진다 */
    async expectReopenClearsAlert() {
      await submitWith(forbidden);
      await expectReopenClearsAlert(dialog, async () => {
        fireEvent.click(trigger());
        await screen.findByRole('dialog');
      });
    },
  };
}

/** 입금 확인(주문 대금 · 재제작 추가 청구) 대화상자가 같은 문구로 거절하는 두 경우를 시험으로 등록한다 */
export function itRejectsLikePaymentConfirm(money: {
  expectClosedWhenCancelled: (message: string) => Promise<void>;
  expectForbiddenAlert: (message: string) => Promise<void>;
}) {
  it('취소 · 반려된 주문(409)이면 닫고 안내하며 최신 내용을 받는다', () =>
    money.expectClosedWhenCancelled(
      '취소되거나 반려된 주문이라 입금을 확인할 수 없어요. 최신 내용을 불러왔어요.',
    ));

  it('권한이 없으면(403) 대화상자 안에 알리고 주문은 다시 받지 않는다', () =>
    money.expectForbiddenAlert(
      '입금을 확인할 권한이 없어요. 운영자 또는 관리자 계정이 필요해요.',
    ));
}
