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
import { useSessionStore } from '@/features/auth/stores/session-store';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import { sseBackend } from '@/lib/api/test-sse';
import type { QuoteSheet } from '../api/quote-sheet-api';
import {
  dfmCheck,
  quoteSheetFixture,
  sheetItem,
} from '../utils/test-quote-sheet';
import type { KakaoPostcodeData } from '@/lib/kakao-postcode';
import { QuoteOrder } from './quote-order';
import { EXPIRED_NOTICE } from '../utils/quote-sheet';

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
// 카카오 검색 화면 대신 고르면 바로 끝나는 버튼을 그린다
vi.mock('@/lib/kakao-postcode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/kakao-postcode')>()),
  loadKakaoPostcode: () => Promise.resolve(),
  embedKakaoPostcode: (
    element: HTMLElement,
    options: { oncomplete: (data: KakaoPostcodeData) => void },
  ) => {
    const pick = document.createElement('button');
    pick.type = 'button';
    pick.textContent = '06220 테헤란로 212';
    pick.onclick = () =>
      options.oncomplete({
        zonecode: '06220',
        userSelectedType: 'R',
        roadAddress: '서울 강남구 테헤란로 212',
        jibunAddress: '서울 강남구 역삼동 718-5',
        autoJibunAddress: '',
        bname: '역삼동',
        buildingName: '',
        apartment: 'N',
      });
    element.append(pick);
  },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  useParams: () => ({ quoteNo: 'Q-1' }),
}));

/** 견적서를 돌려주고 주문을 받는 가짜 백엔드. 재질 · 후공정 이름은 없어 code로 보인다 */
function backend(
  quote: QuoteSheet,
  order: () => Response = () => json(201, { orderNo: 'ORD-1' }),
) {
  return fakeBackend({
    'GET /api/v1/quotes/Q-1': () => json(200, quote),
    'POST /api/v1/orders': order,
  });
}

const confirmButton = () => screen.getByRole('button', { name: '주문 확정' });
/** 아래 바의 막힌 이유 */
const blockedNote = () => {
  const footer = document.querySelector('footer');
  if (!footer) throw new Error('아래 바가 없어요');
  return within(footer).getByRole('status');
};
const SHIPPING_SENT = {
  shipping: {
    recipientName: '김오리',
    phone: '010-1234-5678',
    postalCode: '06220',
    address1: '서울 강남구 테헤란로 212 (역삼동)',
    address2: '10층',
  },
  consents: { shippingPrivacy: true, statusNotifications: false },
};

/** 주소 찾기로 주소를 고르고 상세 주소(필수, 2차 QA 16)를 적은 뒤 배송 정보 수집 · 이용에 동의한다 (받는 분 · 연락처는 회원 정보로 채워져 있다) */
async function fillShipping() {
  fireEvent.click(screen.getByRole('button', { name: '주소 찾기' }));
  fireEvent.click(
    await screen.findByRole('button', { name: '06220 테헤란로 212' }),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.change(screen.getByRole('textbox', { name: '상세 주소 (필수)' }), {
    target: { value: '10층' },
  });
  fireEvent.click(screen.getByRole('checkbox', { name: /배송 정보 수집/ }));
}

const rejectWith = (path: string) => () =>
  json(400, {
    error: {
      code: 'VALIDATION_FAILED',
      message: 'invalid',
      details: { fields: [{ path, message: 'x' }] },
    },
  });

beforeEach(() => {
  setAccessToken('token');
  useSessionStore.setState({
    status: 'authenticated',
    user: {
      publicId: 'usr_1',
      email: 'a@example.com',
      role: 'CUSTOMER',
      name: '김오리',
      phone: '010-1234-5678',
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('QuoteOrder', () => {
  it('경고를 모두 체크하고 동의해야 주문 확정이 켜지고, 확인과 함께 주문한다', async () => {
    const calls = backend(
      quoteSheetFixture({
        items: [
          sheetItem(1, [
            dfmCheck({
              ruleCode: 'MIN_WALL',
              ackRequired: true,
              measured: 0.5,
              threshold: 0.6,
            }),
            dfmCheck({ ruleCode: 'OVERHANG', ackRequired: true }),
            dfmCheck({ ruleCode: 'MIN_FEATURE', ackRequired: false }),
          ]),
          sheetItem(2),
        ],
      }),
    );
    render(<QuoteOrder />);

    await screen.findByRole('heading', { name: '주문 확정' });
    // 품목 줄 아래 그 품목의 경고를 둔다. 조건을 바꾸러 가는 링크는 두지 않는다 (2차 QA 추가 2)
    expect(
      screen.getByRole('heading', { name: '품목 · 경고 확인 0 / 2' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('group', { name: '01 part-1.stl 경고 확인' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('link', { name: '견적서에서 조건 바꾸기' }),
    ).toBeNull();
    expect(confirmButton()).toHaveProperty('disabled', true);
    expect(screen.queryByRole('checkbox', { name: /가는 돌출부/ })).toBeNull();
    expect(blockedNote().textContent).toBe(
      '경고 2개를 더 확인하면 주문을 확정할 수 있어요.',
    );

    fireEvent.click(screen.getByRole('checkbox', { name: /최소 벽 두께/ }));
    fireEvent.click(
      screen.getByRole('checkbox', { name: /아래로 기울어진 면/ }),
    );
    expect(blockedNote().textContent).toBe(
      '주문 내용을 확인했다고 체크해주세요.',
    );
    fireEvent.click(screen.getByRole('checkbox', { name: /품목 · 수량/ }));
    expect(blockedNote().textContent).toBe(
      '배송 정보 수집 · 이용에 동의해주세요.',
    );
    await fillShipping();
    expect(confirmButton()).toHaveProperty('disabled', false);

    fireEvent.click(confirmButton());

    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith('/orders/ORD-1?placed=1'),
    );
    expect(calls.at(-1)?.body).toEqual({
      quoteNo: 'Q-1',
      revisionNo: 2,
      acknowledgeDfmWarnings: true,
      ...SHIPPING_SENT,
    });
  });

  it('안내용 WARN만 있으면 경고 동의 없이 주문하고 경고 확인 값을 보내지 않는다', async () => {
    const calls = backend(
      quoteSheetFixture({
        items: [
          sheetItem(1, [
            dfmCheck({ ruleCode: 'MIN_FEATURE', ackRequired: false }),
          ]),
        ],
      }),
    );
    render(<QuoteOrder />);

    await screen.findByRole('heading', { name: '주문 확정' });
    expect(screen.queryByRole('checkbox', { name: /가는 돌출부/ })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: /품목 · 수량/ }));
    await fillShipping();
    expect(confirmButton()).toHaveProperty('disabled', false);
    fireEvent.click(confirmButton());

    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith('/orders/ORD-1?placed=1'),
    );
    expect(calls.at(-1)?.body).toEqual({
      quoteNo: 'Q-1',
      revisionNo: 2,
      ...SHIPPING_SENT,
    });
  });

  it('경고가 없으면 경고 칸을 숨기고 동의만 받는다', async () => {
    backend(quoteSheetFixture());
    render(<QuoteOrder />);

    await screen.findByRole('heading', { name: '주문 확정' });
    expect(
      screen.getByRole('heading', { name: '제작 조건 · 품목 1개' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('link', { name: '견적서에서 조건 바꾸기' }),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole('checkbox', {
        name: '[필수] 품목 · 수량 · 금액을 확인했어요',
      }),
    );
    fireEvent.click(screen.getByRole('checkbox', { name: /배송 정보 수집/ }));
    expect(confirmButton()).toHaveProperty('disabled', false);
  });

  it('머리에는 견적서 번호와 주문할 수 있을 때만 마감을 쓰고, 몇 번째 견적인지는 쓰지 않는다 (2차 QA 17)', async () => {
    backend(quoteSheetFixture({ revisionNo: 2 }));
    render(<QuoteOrder />);
    const heading = await screen.findByRole('heading', { name: '주문 확정' });
    const head = heading.closest('header')?.textContent;
    expect(head).toMatch(/^주문 확정견적서 Q-1 · .*\d{2}:\d{2}까지 주문 가능$/);
    expect(head).not.toContain('번째');
  });

  it('화면을 연 채 기한이 지나면 머리의 마감을 빼고 만료 안내만 둔다', async () => {
    backend(
      quoteSheetFixture({
        expiresAt: new Date(Date.now() + 300).toISOString(),
      }),
    );
    render(<QuoteOrder />);
    const heading = await screen.findByRole('heading', { name: '주문 확정' });
    const head = () => heading.closest('header')?.textContent;
    expect(head()).toContain('까지 주문 가능');

    // 만료 안내는 문장마다 줄을 바꿔(Sentences) 요소가 나뉘어 글 전체로 확인한다
    await waitFor(
      () => expect(document.body.textContent).toContain(EXPIRED_NOTICE),
      { timeout: 3000 },
    );
    expect(head()).not.toContain('까지');
  });

  it('결제 안내 카드 · 입금 계좌 없이 아래 바에 합계(부가세 포함)를 보인다 (2차 QA 20)', async () => {
    backend(quoteSheetFixture());
    render(<QuoteOrder />);

    await screen.findByRole('heading', { name: '주문 확정' });
    expect(screen.queryByRole('heading', { name: '결제' })).toBeNull();
    // 주문 전에는 계좌를 보이지 않는다(입금만 하고 주문하지 않는 일을 막는다)
    expect(screen.queryByText('123-4567-8901-23')).toBeNull();
    expect(screen.queryByRole('button', { name: '계좌번호 복사' })).toBeNull();
    const footer = document.querySelector('footer');
    if (!footer) throw new Error('아래 바가 없어요');
    expect(within(footer).getByText('합계 · 부가세 포함')).toBeTruthy();
    expect(within(footer).getByText('27,720원')).toBeTruthy();
  });

  it('주문 요약은 합계를 먼저 크게, 견적서와 같은 금액 구성을 접어 두고, 넓은 화면 아래 바는 요약 합계가 보이는 동안 금액을 숨긴다 (S15P31D110-333)', async () => {
    let seen: ((entries: { isIntersecting: boolean }[]) => void) | undefined;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: typeof seen) {
          seen = callback;
        }
        observe() {
          // 시험용 no-op: 보이는지는 위 callback을 직접 불러 정한다
        }
        disconnect() {
          // 시험용 no-op
        }
      },
    );
    // IntersectionObserver 대체는 afterEach의 unstubAllGlobals가 되돌린다
    backend(quoteSheetFixture());
    render(<QuoteOrder />);

    const summary = (
      await screen.findByRole('heading', { name: '주문 요약' })
    ).closest('section')!;
    expect(summary.querySelector('dl')?.textContent).toBe(
      '합계부가세 포함27,720원',
    );
    expect(summary.querySelector('details')?.textContent).toBe(
      '금액 구성품목 금액 합계 (1품목)25,186원' +
        '부가세 전 금액25,200원' +
        '부가세 (10%)2,520원',
    );
    const barTotal = within(document.querySelector('footer')!)
      .getByText('합계 · 부가세 포함')
      .closest('p')!;
    expect(barTotal.className).not.toContain('lg:invisible');
    act(() => seen?.([{ isIntersecting: true }]));
    // 자리는 그대로 두고 넓은 화면(lg)에서만 숨긴다. 휴대폰 아래 바는 늘 금액을 보인다
    expect(barTotal.className).toContain('lg:invisible');
    act(() => seen?.([{ isIntersecting: false }]));
    expect(barTotal.className).not.toContain('lg:invisible');
  });

  it('받는 분을 바꿨다가 내 정보로 채우기로 회원 이름 · 연락처를 다시 넣는다 (5차 QA 2번)', async () => {
    backend(quoteSheetFixture());
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 확정' });

    const fill = screen.getByRole('button', { name: '내 정보로 채우기' });
    // 이미 내 정보면 누를 일이 없어 잠근다
    expect(fill).toHaveProperty('disabled', true);

    const name = screen.getByRole('textbox', { name: '받는 분' });
    const phone = screen.getByRole('textbox', { name: '연락처' });
    fireEvent.change(name, { target: { value: '박받음' } });
    fireEvent.change(phone, { target: { value: '010-9876-5432' } });
    expect(fill).toHaveProperty('disabled', false);

    fireEvent.click(fill);
    expect(name).toHaveProperty('value', '김오리');
    expect(phone).toHaveProperty('value', '010-1234-5678');
    expect(fill).toHaveProperty('disabled', true);
  });

  it.each([
    {
      name: '김오리',
      phone: null,
      expectedName: '김오리',
      expectedPhone: '010-9876-5432',
    },
    {
      name: null,
      phone: '010-1234-5678',
      expectedName: '박받음',
      expectedPhone: '010-1234-5678',
    },
  ])(
    '회원 정보에 없는 칸은 직접 입력한 값을 보존한다 ($name / $phone)',
    async ({ name, phone, expectedName, expectedPhone }) => {
      useSessionStore.setState({
        user: {
          publicId: 'usr_1',
          email: 'a@example.com',
          role: 'CUSTOMER',
          name,
          phone,
        },
      });
      backend(quoteSheetFixture());
      render(<QuoteOrder />);
      await screen.findByRole('heading', { name: '주문 확정' });
      const recipient = screen.getByRole('textbox', { name: '받는 분' });
      const contact = screen.getByRole('textbox', { name: '연락처' });
      fireEvent.change(recipient, { target: { value: '박받음' } });
      fireEvent.change(contact, { target: { value: '010-9876-5432' } });
      const fill = screen.getByRole('button', { name: '내 정보로 채우기' });
      fireEvent.click(fill);
      expect(recipient).toHaveProperty('value', expectedName);
      expect(contact).toHaveProperty('value', expectedPhone);
      expect(fill).toHaveProperty('disabled', true);
    },
  );

  it('회원 정보로 받는 분 · 연락처를 채우고, 주소를 고르면 상세 주소로 포커스를 옮긴다', async () => {
    const calls = backend(quoteSheetFixture());
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 확정' });

    expect(screen.getByRole('textbox', { name: '받는 분' })).toHaveProperty(
      'value',
      '김오리',
    );
    expect(screen.getByRole('textbox', { name: '연락처' })).toHaveProperty(
      'value',
      '010-1234-5678',
    );
    fireEvent.click(screen.getByRole('checkbox', { name: /품목 · 수량/ }));
    await fillShipping();
    expect(screen.getByRole('textbox', { name: '우편번호' })).toHaveProperty(
      'value',
      '06220',
    );
    expect(screen.getByRole('textbox', { name: '주소' })).toHaveProperty(
      'value',
      '서울 강남구 테헤란로 212 (역삼동)',
    );
    const detail = screen.getByRole('textbox', { name: '상세 주소 (필수)' });
    await waitFor(() => expect(document.activeElement).toBe(detail));

    fireEvent.change(detail, { target: { value: '12층' } });
    fireEvent.change(
      screen.getByRole('textbox', { name: '배송 요청 (선택)' }),
      { target: { value: '문 앞' } },
    );
    // [선택] 진행 알림은 처음에 비워 둔다. 고르면 true로 보낸다
    const notify = screen.getByRole('checkbox', { name: /알림 메일 받기/ });
    expect(notify).toHaveProperty('checked', false);
    fireEvent.click(notify);
    fireEvent.click(confirmButton());

    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(calls.at(-1)?.body).toEqual({
      quoteNo: 'Q-1',
      revisionNo: 2,
      shipping: { ...SHIPPING_SENT.shipping, address2: '12층', note: '문 앞' },
      consents: { shippingPrivacy: true, statusNotifications: true },
    });
  });

  it('주소 찾기에서 직접 입력하기를 고르면 우편번호 · 주소를 입력해 서버 규칙대로 주문한다', async () => {
    const calls = backend(quoteSheetFixture());
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 확정' });
    fireEvent.click(screen.getByRole('checkbox', { name: /품목 · 수량/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /배송 정보 수집/ }));
    const postal = screen.getByRole('textbox', { name: '우편번호' });
    const address = screen.getByRole('textbox', { name: '주소' });
    expect(postal).toHaveProperty('readOnly', true);

    // 빈 채로 내면 주소 찾기를 안내한다. 직접 입력으로 바꾸면 그 안내는 맞지 않아 지운다
    fireEvent.click(confirmButton());
    expect(screen.getByText('주소 찾기로 주소를 골라주세요.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '주소 찾기' }));
    fireEvent.click(
      await screen.findByRole('button', { name: '직접 입력하기' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(postal));
    expect(postal).toHaveProperty('readOnly', false);
    expect(address).toHaveProperty('readOnly', false);
    expect(screen.queryByText('주소 찾기로 주소를 골라주세요.')).toBeNull();
    // 직접 입력하는 칸은 눌러도 주소 찾기를 열지 않는다
    fireEvent.click(postal);
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(confirmButton());
    expect(document.activeElement).toBe(postal);
    expect(screen.getByText('우편번호를 입력해주세요.')).toBeTruthy();
    expect(screen.getByText('주소를 입력해주세요.')).toBeTruthy();

    fireEvent.change(postal, { target: { value: '0622' } });
    fireEvent.click(confirmButton());
    expect(screen.getByText('우편번호 5자리를 입력해주세요.')).toBeTruthy();

    // 하이픈 · 공백은 지우고, 붙여 넣은 줄바꿈은 한 칸 띄어쓰기로
    fireEvent.change(postal, { target: { value: '06-220' } });
    expect(postal).toHaveProperty('value', '06220');
    // 5자리를 넘게 치면 더 들어가지 않는다
    fireEvent.change(postal, { target: { value: '062201' } });
    expect(postal).toHaveProperty('value', '06220');
    fireEvent.change(address, {
      target: { value: '서울 강남구\n테헤란로 212' },
    });
    expect(address).toHaveProperty('value', '서울 강남구 테헤란로 212');
    expect(screen.queryByText('주소를 입력해주세요.')).toBeNull();
    // 상세 주소는 필수다 (2차 QA 16)
    expect(screen.getByText('상세 주소를 입력해주세요.')).toBeTruthy();
    fireEvent.change(
      screen.getByRole('textbox', { name: '상세 주소 (필수)' }),
      {
        target: { value: '10층' },
      },
    );
    fireEvent.click(confirmButton());

    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(calls.at(-1)?.body).toMatchObject({
      shipping: {
        ...SHIPPING_SENT.shipping,
        address1: '서울 강남구 테헤란로 212',
      },
    });
  });

  it('빈 칸 · 형식 오류는 칸 오류로 보이고 첫 오류 칸으로 포커스를 옮기며 보내지 않는다', async () => {
    useSessionStore.setState({ user: null });
    const calls = backend(quoteSheetFixture());
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 확정' });
    fireEvent.click(screen.getByRole('checkbox', { name: /품목 · 수량/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /배송 정보 수집/ }));
    fireEvent.change(screen.getByRole('textbox', { name: '연락처' }), {
      target: { value: '1234' },
    });

    fireEvent.click(confirmButton());

    const name = screen.getByRole('textbox', { name: '받는 분' });
    expect(document.activeElement).toBe(name);
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('받는 분 이름을 입력해주세요.')).toBeTruthy();
    expect(
      screen.getByText('연락처를 정확히 입력해주세요. 예: 010-1234-5678'),
    ).toBeTruthy();
    expect(screen.getByText('주소 찾기로 주소를 골라주세요.')).toBeTruthy();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);

    // 고친 칸의 오류만 지운다
    fireEvent.change(name, { target: { value: '김오리' } });
    expect(screen.queryByText('받는 분 이름을 입력해주세요.')).toBeNull();
    expect(
      screen.getByText('연락처를 정확히 입력해주세요. 예: 010-1234-5678'),
    ).toBeTruthy();
  });

  it('서버가 칸을 거절(400 fields)하면 그 칸 오류로 보이고 포커스를 옮긴다', async () => {
    backend(quoteSheetFixture(), rejectWith('shipping.phone'));
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 확정' });
    fireEvent.click(screen.getByRole('checkbox', { name: /품목 · 수량/ }));
    await fillShipping();

    fireEvent.click(confirmButton());

    const phone = screen.getByRole('textbox', { name: '연락처' });
    await waitFor(() => expect(document.activeElement).toBe(phone));
    expect(
      screen.getByText('연락처를 정확히 입력해주세요. 예: 010-1234-5678'),
    ).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('서버가 배송 동의를 거절하면 체크를 풀고 막힌 이유로 알린다', async () => {
    backend(quoteSheetFixture(), rejectWith('consents.shippingPrivacy'));
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 확정' });
    fireEvent.click(screen.getByRole('checkbox', { name: /품목 · 수량/ }));
    await fillShipping();

    fireEvent.click(confirmButton());

    const consent = screen.getByRole('checkbox', { name: /배송 정보 수집/ });
    await waitFor(() => expect(consent).toHaveProperty('checked', false));
    // 주문하는 중이 풀린 뒤 옮긴다
    await waitFor(() => expect(document.activeElement).toBe(consent));
    expect(blockedNote().textContent).toBe(
      '배송 정보 수집 · 이용에 동의해주세요.',
    );
  });

  it('수량 할인은 할인율로 금액이 맞을 때만 적는다 (운영자가 정한 금액은 빼기)', async () => {
    const manual = {
      ...sheetItem(2),
      pricingSource: 'MANUAL' as const,
      price: { ...sheetItem(2).price!, lineTotal: 20000 },
    };
    backend(quoteSheetFixture({ items: [sheetItem(1), manual] }));
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 확정' });

    const rows = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(rows.find((row) => row?.includes('01 part-1.stl'))).toMatch(
      /5% 할인/,
    );
    expect(rows.find((row) => row?.includes('02 part-2.stl'))).not.toMatch(
      /할인/,
    );
  });

  it.each([
    ['이미 주문한 견적', { status: 'ACCEPTED' as const }],
    [
      '최소 금액이 모자란 견적',
      {
        summary: {
          ...quoteSheetFixture().summary,
          minimumOrderMet: false,
          shortfallKrw: 800,
        },
      },
    ],
  ])('%s은 견적서로 보낸다', async (_, overrides) => {
    backend(quoteSheetFixture(overrides));
    render(<QuoteOrder />);

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith('/quotes/Q-1'),
    );
    expect(screen.queryByRole('button', { name: '주문 확정' })).toBeNull();
    // 옮기는 중에는 04 단계를 켜지 않는다
    expect(screen.queryByRole('list', { name: '견적 단계' })).toBeNull();
  });

  it('다시 시도할 수 있는 실패 뒤 체크를 풀면 실패 안내와 막힌 이유를 함께 보인다', async () => {
    backend(quoteSheetFixture(), () => apiError(500, 'INTERNAL_ERROR'));
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 확정' });
    expect(screen.getByRole('list', { name: '견적 단계' })).toBeTruthy();
    const consent = screen.getByRole('checkbox', { name: /품목 · 수량/ });

    fireEvent.click(consent);
    await fillShipping();
    fireEvent.click(confirmButton());
    await screen.findByRole('alert');
    // '주문하는 중'이 풀린 뒤 다시 누를 수 있다
    await waitFor(() =>
      expect(confirmButton()).toHaveProperty('disabled', false),
    );

    fireEvent.click(consent);
    expect(screen.getByRole('alert').textContent).toBe(
      '주문하지 못했어요. 잠시 후 다시 시도해주세요.',
    );
    expect(blockedNote().textContent).toBe(
      '주문 내용을 확인했다고 체크해주세요.',
    );
  });

  it('다시 눌러도 같은 실패(리비전 바뀜) 뒤에는 주문 확정을 잠근다', async () => {
    backend(quoteSheetFixture(), () => apiError(409, 'QUOTE_REVISION_CHANGED'));
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 확정' });

    fireEvent.click(screen.getByRole('checkbox', { name: /품목 · 수량/ }));
    await fillShipping();
    fireEvent.click(confirmButton());

    await screen.findByRole('alert');
    // '주문하는 중'이 풀린 뒤에도 잠겨 있다
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '주문하는 중' })).toBeNull(),
    );
    expect(confirmButton()).toHaveProperty('disabled', true);
  });
});

/** GET /quotes/Q-1이 지금 돌려줄 견적을 바꿔 가며 신호를 보내는 가짜 서버 */
function server(first: QuoteSheet) {
  let current = first;
  const api = sseBackend({
    'GET /api/v1/quotes/Q-1': () => json(200, current),
  });
  return {
    ...api,
    change(next: QuoteSheet) {
      current = next;
      act(() => api.push('QUOTE_UPDATED'));
    },
  };
}

describe('QuoteOrder 변경 신호 (DFM 설명이 AI 문구로 바뀜, F2-04)', () => {
  const DEFAULT_TEXT = '선택한 재질의 권장 벽 두께보다 얇아요.';
  const AI_ADVICE = '해당 벽을 두껍게 수정하는 방법을 검토해 주세요.';
  const warned = (source: 'DEFAULT' | 'AI', patch: Partial<QuoteSheet> = {}) =>
    quoteSheetFixture({
      items: [
        sheetItem(1, [
          dfmCheck({
            ruleCode: 'MIN_WALL',
            ackRequired: true,
            measured: 0.45,
            threshold: 0.6,
            explanation:
              source === 'AI' ? `${DEFAULT_TEXT} ${AI_ADVICE}` : DEFAULT_TEXT,
            explanationSource: source,
          }),
        ]),
      ],
      ...patch,
    });

  it('AI 설명 저장 신호를 받으면 경고 확인 글만 바꾸고, 체크한 경고와 적던 칸은 그대로 둔다', async () => {
    const api = server(warned('DEFAULT'));
    render(<QuoteOrder />);
    const box = await screen.findByRole('checkbox', { name: /최소 벽 두께/ });
    fireEvent.click(box);
    const detail = screen.getByRole('textbox', { name: /상세 주소/ });
    fireEvent.change(detail, { target: { value: '3층' } });
    await waitFor(() => expect(api.open('quotes')).toBe(1));

    api.change(warned('AI'));

    await waitFor(() =>
      expect(box.closest('label')?.textContent).toContain(AI_ADVICE),
    );
    expect(box.isConnected).toBe(true);
    expect(box).toHaveProperty('checked', true);
    expect(detail).toHaveProperty('value', '3층');
    expect(router.replace).not.toHaveBeenCalled();
  });

  it.each([
    ['만료', { status: 'EXPIRED' as const }],
    ['다음 차수', { revisionNo: 3 }],
  ])(
    '상태 · 차수가 바뀐 신호(%s)는 받지 않아 견적서로 옮기지 않고 적던 칸을 지킨다',
    async (_, patch) => {
      const api = server(warned('DEFAULT'));
      render(<QuoteOrder />);
      const detail = await screen.findByRole('textbox', { name: /상세 주소/ });
      fireEvent.change(detail, { target: { value: '3층' } });
      await waitFor(() => expect(api.open('quotes')).toBe(1));
      const reads = countCalls(api.calls, 'GET /api/v1/quotes/Q-1');

      api.change(warned('AI', patch));

      await waitFor(() =>
        expect(countCalls(api.calls, 'GET /api/v1/quotes/Q-1')).toBe(reads + 1),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(router.replace).not.toHaveBeenCalled();
      expect(detail.isConnected).toBe(true);
      expect(detail).toHaveProperty('value', '3층');
      expect(document.body.textContent).not.toContain(AI_ADVICE);
    },
  );
});

describe('QuoteOrder 저장한 배송지 (내 정보의 배송지 목록)', () => {
  const home = {
    addressId: 'adr_home',
    label: '집',
    recipientName: '박받음',
    phone: '01098765432',
    postalCode: '04524',
    address1: '서울 중구 세종대로 110',
    address2: '3층',
    note: '문 앞에 놓아주세요',
    isDefault: true,
  };
  const office = {
    ...home,
    addressId: 'adr_office',
    label: null,
    recipientName: '최회사',
    phone: '021234567',
    address2: '9층',
    note: null,
    isDefault: false,
  };
  const HOME_SENT = {
    recipientName: '박받음',
    phone: '010-9876-5432',
    postalCode: '04524',
    address1: '서울 중구 세종대로 110',
    address2: '3층',
    note: '문 앞에 놓아주세요',
  };

  /** 견적서 · 주문에 더해 저장한 배송지를 돌려주고 배송지 추가를 받는다 */
  function backendWithAddresses(
    items: object[],
    saveAddress: () => Response = () => json(201, office),
    limit = 10,
  ) {
    return fakeBackend({
      'GET /api/v1/quotes/Q-1': () => json(200, quoteSheetFixture()),
      'POST /api/v1/orders': () => json(201, { orderNo: 'ORD-1' }),
      'GET /api/v1/me/addresses': () => json(200, { items, limit }),
      'POST /api/v1/me/addresses': saveAddress,
    });
  }
  const field = (name: string) => screen.getByRole('textbox', { name });
  const SAVE_LABEL = '이 배송지를 배송지 목록에 저장';
  const saveBox = () => screen.queryByRole('checkbox', { name: SAVE_LABEL });
  const agree = () => {
    fireEvent.click(screen.getByRole('checkbox', { name: /품목 · 수량/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /배송 정보 수집/ }));
  };

  it('기본 배송지를 미리 채우고 그대로 주문한다. 저장한 배송지라 저장 체크박스는 두지 않는다', async () => {
    const calls = backendWithAddresses([home, office]);
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 확정' });

    await waitFor(() =>
      expect(field('받는 분')).toHaveProperty('value', '박받음'),
    );
    expect(field('연락처')).toHaveProperty('value', '010-9876-5432');
    expect(field('우편번호')).toHaveProperty('value', '04524');
    expect(field('주소')).toHaveProperty('value', '서울 중구 세종대로 110');
    expect(field('상세 주소 (필수)')).toHaveProperty('value', '3층');
    expect(field('배송 요청 (선택)')).toHaveProperty(
      'value',
      '문 앞에 놓아주세요',
    );
    expect(saveBox()).toBeNull();

    agree();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(
      calls.find((call) => call.path === '/api/v1/orders')?.body,
    ).toMatchObject({ shipping: HOME_SENT });
    expect(countCalls(calls, 'POST /api/v1/me/addresses')).toBe(0);
  });

  it('배송지 목록에서 다른 배송지를 고르면 칸을 그 값으로 바꾼다', async () => {
    backendWithAddresses([home, office]);
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 확정' });

    fireEvent.click(await screen.findByRole('button', { name: '배송지 목록' }));
    const dialog = await screen.findByRole('dialog', { name: '배송지 목록' });
    // 지금 칸에 채워진 배송지를 알린다
    expect(
      within(dialog).getByRole('button', { name: /집/, pressed: true }),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /최회사/ }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(field('받는 분')).toHaveProperty('value', '최회사');
    expect(field('연락처')).toHaveProperty('value', '02-123-4567');
    expect(field('상세 주소 (필수)')).toHaveProperty('value', '9층');
    // 고른 배송지에 배송 요청이 없으면 앞 배송지의 요청을 남기지 않는다
    expect(field('배송 요청 (선택)')).toHaveProperty('value', '');
    expect(saveBox()).toBeNull();
  });

  it('먼저 손댄 칸은 늦게 온 기본 배송지로 덮어쓰지 않는다', async () => {
    let release: (response: Response) => void = () => {};
    fakeBackend({
      'GET /api/v1/quotes/Q-1': () => json(200, quoteSheetFixture()),
      'GET /api/v1/me/addresses': () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    });
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 확정' });
    fireEvent.change(field('받는 분'), { target: { value: '직접 입력' } });

    await act(async () => {
      release(json(200, { items: [home], limit: 10 }));
    });
    await screen.findByRole('button', { name: '배송지 목록' });
    expect(field('받는 분')).toHaveProperty('value', '직접 입력');
    expect(field('우편번호')).toHaveProperty('value', '');
  });

  it('새 배송지는 체크했을 때만 주문한 뒤 목록에 저장한다', async () => {
    const calls = backendWithAddresses([]);
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 확정' });

    // 저장한 배송지가 없으면 목록 버튼을 두지 않는다
    const box = await screen.findByRole('checkbox', { name: SAVE_LABEL });
    expect(screen.queryByRole('button', { name: '배송지 목록' })).toBeNull();
    expect(box).toHaveProperty('checked', false);
    fireEvent.click(screen.getByRole('checkbox', { name: /품목 · 수량/ }));
    await fillShipping();
    fireEvent.click(box);
    fireEvent.click(confirmButton());

    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith('/orders/ORD-1?placed=1'),
    );
    // 주문이 먼저, 배송지 저장이 그다음이다
    const sent = calls.filter((call) => call.method === 'POST');
    expect(sent.map((call) => call.path)).toEqual([
      '/api/v1/orders',
      '/api/v1/me/addresses',
    ]);
    expect(sent[1]?.body).toEqual(SHIPPING_SENT.shipping);
  });

  it('체크하지 않으면 저장하지 않는다', async () => {
    const calls = backendWithAddresses([]);
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 확정' });
    await screen.findByRole('checkbox', { name: SAVE_LABEL });
    fireEvent.click(screen.getByRole('checkbox', { name: /품목 · 수량/ }));
    await fillShipping();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(router.push).toHaveBeenCalledTimes(1));
    expect(countCalls(calls, 'POST /api/v1/me/addresses')).toBe(0);
  });

  it('배송지 저장에 실패해도 주문 상세로 간다', async () => {
    const calls = backendWithAddresses([], () =>
      apiError(409, 'ADDRESS_LIMIT_REACHED', { limit: 10 }),
    );
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 확정' });
    fireEvent.click(await screen.findByRole('checkbox', { name: SAVE_LABEL }));
    fireEvent.click(screen.getByRole('checkbox', { name: /품목 · 수량/ }));
    await fillShipping();
    fireEvent.click(confirmButton());
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith('/orders/ORD-1?placed=1'),
    );
    expect(countCalls(calls, 'POST /api/v1/me/addresses')).toBe(1);
  });

  it('목록이 가득 차면 저장 체크박스를 잠그고 까닭을 적는다', async () => {
    backendWithAddresses([{ ...home, isDefault: false }], undefined, 1);
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 확정' });
    const box = await screen.findByRole('checkbox', { name: SAVE_LABEL });
    expect(box).toHaveProperty('disabled', true);
    expect(screen.getByText(/배송지는 1개까지 저장할 수 있어요/)).toBeTruthy();
  });
});
