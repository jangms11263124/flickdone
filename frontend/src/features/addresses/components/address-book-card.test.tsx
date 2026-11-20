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
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
  type BackendCall,
} from '@/lib/api/test-backend';
import type { KakaoPostcodeData } from '@/lib/kakao-postcode';
import type { SavedAddress } from '../api/addresses-api';
import { AddressBookCard } from './address-book-card';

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

const home: SavedAddress = {
  addressId: 'adr_home',
  label: '집',
  recipientName: '김오리',
  phone: '01012345678',
  postalCode: '06220',
  address1: '서울 강남구 테헤란로 212',
  address2: '10층',
  note: '문 앞에 놓아주세요',
  isDefault: true,
};
const office: SavedAddress = {
  addressId: 'adr_office',
  label: null,
  recipientName: '박회사',
  phone: '021234567',
  postalCode: '04524',
  address1: '서울 중구 세종대로 110',
  address2: '3층',
  note: null,
  isDefault: false,
};

type Routes = Parameters<typeof fakeBackend>[0];

/** 목록을 들고 있는 가짜 백엔드. 쓰기 뒤 다시 받으면 바뀐 목록을 준다 */
function renderCard(initial: SavedAddress[], routes: Routes = {}) {
  let items = initial;
  const calls = fakeBackend({
    'GET /api/v1/me/addresses': () => json(200, { items, limit: 10 }),
    'POST /api/v1/me/addresses': ({ body }: BackendCall) => {
      const created = {
        ...office,
        ...(body as object),
        addressId: 'adr_new',
        phone: '01099998888',
        isDefault: items.length === 0,
      } as SavedAddress;
      items = [...items, created];
      return json(201, created);
    },
    'PATCH /api/v1/me/addresses/adr_office': ({ body }: BackendCall) => {
      const patch = body as Partial<SavedAddress>;
      items = items
        .map((item) =>
          item.addressId === 'adr_office'
            ? { ...item, ...patch }
            : { ...item, isDefault: patch.isDefault ? false : item.isDefault },
        )
        .sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
      return json(200, items[0]);
    },
    'DELETE /api/v1/me/addresses/adr_office': () => {
      items = items.filter((item) => item.addressId !== 'adr_office');
      return new Response(null, { status: 204 });
    },
    ...routes,
  });
  render(<AddressBookCard />);
  return calls;
}

const press = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element);
  });
};
const button = (name: string) => screen.getByRole('button', { name });
const card = () => screen.getByRole('region', { name: /배송지/ });
const rows = () => within(card()).getAllByRole('listitem');
const typeInto = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AddressBookCard', () => {
  it('저장한 배송지를 기본 배송지부터 보이고, 기본이 아닌 줄에만 기본으로 지정을 둔다', async () => {
    renderCard([home, office]);
    await waitFor(() => expect(rows()).toHaveLength(2));

    const [first, second] = rows();
    expect(first!.textContent).toContain('집');
    expect(first!.textContent).toContain('기본 배송지');
    expect(first!.textContent).toContain('김오리 · 연락처 010-1234-5678');
    expect(first!.textContent).toContain(
      '(06220) 서울 강남구 테헤란로 212 10층',
    );
    expect(first!.textContent).toContain('배송 요청 문 앞에 놓아주세요');
    expect(
      within(first!).queryByRole('button', { name: /기본 배송지로 지정/ }),
    ).toBeNull();
    // 이름이 없는 배송지는 받는 분으로 부른다
    expect(second!.textContent).toContain('박회사');
    expect(second!.textContent).toContain('02-123-4567');
    expect(button('박회사 기본 배송지로 지정')).toBeTruthy();
    expect(button('박회사 수정')).toBeTruthy();
    expect(button('박회사 삭제')).toBeTruthy();
    expect(card().textContent).toContain('2/10');
  });

  it('배송지가 없으면 빈 안내를 보이고, 첫 배송지는 기본 배송지로 잠근 채 추가한다', async () => {
    const calls = renderCard([]);
    expect(await screen.findByText('저장한 배송지가 없어요.')).toBeTruthy();

    await press(button('배송지 추가'));
    const dialog = await screen.findByRole('dialog', { name: '배송지 추가' });
    const defaultBox = within(dialog).getByRole('checkbox', {
      name: '기본 배송지로 지정',
    });
    expect(defaultBox).toHaveProperty('checked', true);
    expect(defaultBox).toHaveProperty('disabled', true);

    // 빈 칸으로 저장하면 보내지 않고 첫 오류 칸으로 간다
    await press(within(dialog).getByRole('button', { name: '저장' }));
    expect(
      within(dialog).getByText('받는 분 이름을 입력해주세요.'),
    ).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('받는 분'));
    expect(countCalls(calls, 'POST /api/v1/me/addresses')).toBe(0);

    typeInto('배송지 이름 (선택)', '본가');
    typeInto('받는 분', '김오리');
    typeInto('연락처', '010-9999-8888');
    await press(within(dialog).getByRole('button', { name: '주소 찾기' }));
    await press(
      await screen.findByRole('button', { name: '06220 테헤란로 212' }),
    );
    typeInto('상세 주소 (필수)', '101호');
    await press(button('저장'));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      label: '본가',
      recipientName: '김오리',
      phone: '010-9999-8888',
      postalCode: '06220',
      address1: '서울 강남구 테헤란로 212 (역삼동)',
      address2: '101호',
      isDefault: true,
    });
    expect(rows()).toHaveLength(1);
    expect(within(card()).getByRole('status').textContent).toBe('저장했어요');
  });

  it('수정은 저장한 값을 채워 열고, 비운 이름 · 배송 요청은 null로 보낸다', async () => {
    const calls = renderCard([home, office]);
    await waitFor(() => expect(rows()).toHaveLength(2));

    await press(button('박회사 수정'));
    const dialog = await screen.findByRole('dialog', { name: '배송지 수정' });
    expect(screen.getByLabelText('받는 분')).toHaveProperty('value', '박회사');
    expect(screen.getByLabelText('연락처')).toHaveProperty(
      'value',
      '02-123-4567',
    );
    expect(screen.getByLabelText('우편번호')).toHaveProperty('value', '04524');
    typeInto('받는 분', '박대리');
    typeInto('배송 요청 (선택)', '경비실에 맡겨주세요');
    await press(within(dialog).getByRole('button', { name: '저장' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({
      label: null,
      recipientName: '박대리',
      phone: '02-123-4567',
      postalCode: '04524',
      address1: '서울 중구 세종대로 110',
      address2: '3층',
      note: '경비실에 맡겨주세요',
    });
    expect(rows()[1]!.textContent).toContain('박대리');
  });

  it('기본으로 지정하면 목록을 다시 받아 맨 앞으로 옮기고 같은 줄의 수정으로 포커스를 옮긴다', async () => {
    const calls = renderCard([home, office]);
    await waitFor(() => expect(rows()).toHaveLength(2));

    const target = button('박회사 기본 배송지로 지정');
    target.focus();
    await press(target);

    await waitFor(() =>
      expect(rows()[0]!.textContent).toContain('박회사기본 배송지'),
    );
    expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({
      isDefault: true,
    });
    expect(document.activeElement).toBe(button('박회사 수정'));
    expect(within(card()).getByRole('status').textContent).toBe(
      '기본 배송지를 바꿨어요',
    );
    expect(button('집 기본 배송지로 지정')).toBeTruthy();
  });

  it('기본 지정에 실패하면 빨간 글로 알린다', async () => {
    renderCard([home, office], {
      'PATCH /api/v1/me/addresses/adr_office': () =>
        apiError(500, 'INTERNAL_ERROR'),
    });
    await waitFor(() => expect(rows()).toHaveLength(2));
    await press(button('박회사 기본 배송지로 지정'));
    expect((await screen.findByRole('alert')).textContent).toBe(
      '기본 배송지를 바꾸지 못했어요. 잠시 후 다시 시도해주세요.',
    );
  });

  it('삭제는 확인 창에서 한 번 묻고, 지운 뒤 배송지 추가로 포커스를 옮긴다', async () => {
    const calls = renderCard([home, office]);
    await waitFor(() => expect(rows()).toHaveLength(2));

    await press(button('박회사 삭제'));
    const dialog = await screen.findByRole('dialog', {
      name: '배송지를 삭제할까요?',
    });
    expect(dialog.textContent).toContain('서울 중구 세종대로 110 3층');
    // 취소하면 지우지 않는다
    await press(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(countCalls(calls, 'DELETE /api/v1/me/addresses/adr_office')).toBe(0);

    await press(button('박회사 삭제'));
    await press(await screen.findByRole('button', { name: '삭제하기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(countCalls(calls, 'DELETE /api/v1/me/addresses/adr_office')).toBe(1);
    expect(rows()).toHaveLength(1);
    await waitFor(() =>
      expect(document.activeElement).toBe(button('배송지 추가')),
    );
  });

  it('삭제에 실패하면 창 안에 알리고 다시 누를 수 있다', async () => {
    renderCard([home, office], {
      'DELETE /api/v1/me/addresses/adr_office': () =>
        apiError(500, 'INTERNAL_ERROR'),
    });
    await waitFor(() => expect(rows()).toHaveLength(2));
    await press(button('박회사 삭제'));
    await press(await screen.findByRole('button', { name: '삭제하기' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      '삭제하지 못했어요. 잠시 후 다시 시도해주세요.',
    );
    expect(button('삭제하기')).toHaveProperty('disabled', false);
    // 창이 열린 동안 뒤 화면은 읽기에서 빠져 있어 숨은 줄까지 센다
    expect(screen.getAllByRole('listitem', { hidden: true })).toHaveLength(2);
  });

  it('가득 차면 배송지 추가를 잠그고 까닭을 적는다', async () => {
    renderCard(
      Array.from({ length: 10 }, (_, i) => ({
        ...office,
        addressId: `adr_${i}`,
        isDefault: i === 0,
      })),
    );
    await waitFor(() => expect(rows()).toHaveLength(10));
    expect(button('배송지 추가')).toHaveProperty('disabled', true);
    expect(
      screen.getByText('배송지는 10개까지 저장할 수 있어요.'),
    ).toBeTruthy();
  });

  it('서버가 가득 찼다고 거절하면(409) 창 안에 알린다', async () => {
    renderCard([home], {
      'POST /api/v1/me/addresses': () =>
        apiError(409, 'ADDRESS_LIMIT_REACHED', { limit: 10 }),
    });
    await waitFor(() => expect(rows()).toHaveLength(1));
    await press(button('배송지 추가'));
    const dialog = await screen.findByRole('dialog', { name: '배송지 추가' });
    // 수집 · 이용 고지를 '보기'로 펼쳐 볼 수 있다 (동의 체크박스는 없다)
    const notice = within(dialog).getByLabelText(
      '배송지 정보 수집 · 이용 안내 보기',
    );
    expect(notice.closest('details')?.textContent).toContain(
      '배송지를 삭제하거나 회원 탈퇴 시까지 보관합니다.',
    );
    expect(within(dialog).getAllByRole('checkbox')).toHaveLength(1);
    // 첫 배송지가 아니면 기본 지정은 고를 수 있다
    expect(
      within(dialog).getByRole('checkbox', { name: '기본 배송지로 지정' }),
    ).toHaveProperty('disabled', false);
    typeInto('받는 분', '김오리');
    typeInto('연락처', '010-9999-8888');
    await press(within(dialog).getByRole('button', { name: '주소 찾기' }));
    await press(
      await screen.findByRole('button', { name: '06220 테헤란로 212' }),
    );
    typeInto('상세 주소 (필수)', '101호');
    await press(button('저장'));
    expect((await screen.findByRole('alert')).textContent).toContain(
      '배송지는 10개까지 저장할 수 있어요.',
    );
    expect(screen.getByRole('dialog', { name: '배송지 추가' })).toBeTruthy();
  });

  it('불러오지 못하면 다시 불러오기를 두고, 누르면 다시 받는다', async () => {
    let fail = true;
    const calls = renderCard([home], {
      'GET /api/v1/me/addresses': () =>
        fail
          ? apiError(500, 'INTERNAL_ERROR')
          : json(200, { items: [home], limit: 10 }),
    });
    expect(await screen.findByText('배송지를 불러오지 못했어요.')).toBeTruthy();
    expect(button('배송지 추가')).toHaveProperty('disabled', true);
    fail = false;
    await press(button('다시 불러오기'));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(countCalls(calls, 'GET /api/v1/me/addresses')).toBe(2);
  });
});
