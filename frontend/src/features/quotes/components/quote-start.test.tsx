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
import { setAccessToken } from '@/lib/api';
import { fakeBackend, json } from '@/lib/api/test-backend';
import type { UploadItem } from '@/features/files/utils/upload-items';
import { readGenRecord } from '@/features/model-jobs/utils/gen-session';
import {
  interpretation,
  modelJob,
} from '@/features/model-jobs/utils/test-model-job';
import { sseBackend } from '@/lib/api/test-sse';
import type { RecentQuotes } from '../hooks/use-recent-quotes';
import { QuoteStart } from './quote-start';

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const session = vi.hoisted(() => ({
  status: 'guest' as 'guest' | 'authenticated',
  user: null as { publicId: string; role: string } | null,
}));
vi.mock('@/features/auth/hooks/use-session', () => ({
  useSession: () => session,
}));

const recent = vi.hoisted(() => ({ value: null as RecentQuotes | null }));
vi.mock('../hooks/use-recent-quotes', () => ({
  useRecentQuotes: () => recent.value,
}));

// 업로드는 훅 단위 테스트가 맡고, 여기서는 올라간 파일 목록만 바꿔 끼운다
const uploads = vi.hoisted(() => ({
  items: [] as UploadItem[],
  add: vi.fn(),
}));
vi.mock('@/features/files/hooks/use-model-uploads', async () => {
  const { summarizeUploads } =
    await import('@/features/files/utils/upload-items');
  return {
    useModelUploads: () => ({
      items: uploads.items,
      ...summarizeUploads(uploads.items),
      add: uploads.add,
      retry: vi.fn(),
      remove: vi.fn(),
      removeProblems: vi.fn(),
      fail: vi.fn(),
    }),
  };
});

const DONE: UploadItem = {
  key: '1',
  name: 'bracket_v3.stl',
  sizeBytes: 1024,
  status: 'done',
  progress: 1,
  fileId: 'fil_1',
  message: null,
};

beforeEach(() => {
  session.status = 'guest';
  session.user = null;
  recent.value = { quotes: [], loadedAt: 0 };
  uploads.items = [];
  uploads.add.mockReset();
  router.push.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const composer = () =>
  screen.getByRole('textbox', {
    name: 'AI에게 보낼 글',
  }) as HTMLTextAreaElement;
const log = () => screen.getByRole('log', { name: 'AI 대화' });
// 고른 탭의 패널 (AI 대화 탭이면 인사 · 최근 견적 · 대화 목록)
const panel = () => screen.getByRole('tabpanel');

// 최근 견적이 없는 회원 고객으로 로그인 (말로 만들기를 쓸 수 있다)
function customer() {
  setAccessToken('token');
  session.status = 'authenticated';
  session.user = { publicId: 'usr_1', role: 'CUSTOMER' };
}

const INTERPRET = 'POST /api/v1/model-jobs/interpret';

function sendText(text: string) {
  fireEvent.change(composer(), { target: { value: text } });
  fireEvent.keyDown(composer(), { key: 'Enter' });
}

// 최근 견적이 하나 있는 고객으로 로그인
function returningCustomer() {
  session.status = 'authenticated';
  session.user = { publicId: 'usr_1', role: 'CUSTOMER' };
  recent.value = {
    loadedAt: Date.parse('2026-11-03T01:00:00Z'),
    quotes: [
      {
        quoteNo: 'Q-261012-0003',
        status: 'QUOTED',
        revisionNo: 1,
        itemsCount: 2,
        totalWithVat: 57970,
        currency: 'KRW',
        expiresAt: '2026-11-06T05:30:00Z',
        createdAt: '2026-10-12T06:10:00Z',
        orderNo: null,
      },
    ],
  };
}

describe('QuoteStart', () => {
  it('처음 온 고객: 단계는 01 모델 준비, 제목 · 인사 · 입력창이 말로 만들기를 안내하고 예시 칩은 모양 예시 3개', () => {
    render(<QuoteStart />);

    expect(
      screen.getByRole('heading', {
        name: '파일을 올리거나, 만들고 싶은 걸 말해주세요',
      }),
    ).toBeTruthy();
    const current = screen
      .getByRole('list', { name: '견적 단계' })
      .querySelector('[aria-current="step"]');
    expect(current?.textContent).toContain('모델 준비');

    expect(
      screen
        .getByRole('tab', { name: /AI 대화/ })
        .getAttribute('aria-selected'),
    ).toBe('true');
    const greeting = within(panel()).getByText('무엇을 만들어 볼까요?');
    // 반짝이는 AI 대화 탭에만 두고 카드 제목에는 되풀이하지 않는다 (5장 19번)
    expect(greeting.parentElement?.querySelector('svg')).toBeNull();
    expect(
      screen.getByRole('tab', { name: /AI 대화/ }).querySelector('svg'),
    ).toBeTruthy();
    // 인사는 처음부터 있는 안내라 새 메시지 알림 영역(log)에 넣지 않는다
    expect(within(log()).queryByText('무엇을 만들어 볼까요?')).toBeNull();
    // ⓘ 안내는 할 일 한 문장만 (이유 문장은 두지 않는다)
    expect(
      within(panel()).getByText(
        '치수가 정확해야 하는 부품은 파일로 올려주세요.',
      ),
    ).toBeTruthy();
    expect(composer().placeholder).toBe(
      '만들고 싶은 모양이나 원하는 조건을 적어주세요',
    );
    expect(screen.getByText(/말로\s+만들어보세요/)).toBeTruthy();
    expect(
      within(screen.getByRole('group', { name: '눌러서 채우기' }))
        .getAllByRole('button')
        .map((chip) => chip.textContent),
    ).toEqual([
      '“아기 고양이 키링, 40mm”',
      '“책상용 이어폰 거치대”',
      '“이름 새긴 명판 10cm”',
    ]);
    // '준비 중'은 쓰지 않는다 (개발 스위치를 지우고 운영에도 연다, S15P31D110-236)
    expect(document.body.textContent).not.toContain('준비 중');
  });

  it('예시 칩은 보내지 않고 입력창만 채운 뒤 입력 칸으로 옮긴다', () => {
    render(<QuoteStart />);
    fireEvent.click(
      screen.getByRole('button', { name: '“아기 고양이 키링, 40mm”' }),
    );

    expect(composer().value).toBe('아기 고양이 키링, 40mm');
    expect(document.activeElement).toBe(composer());
    expect(within(log()).queryByText(/보낸 글/)).toBeNull();

    // 쓰던 글은 지우지 않고 뒤에 잇는다
    fireEvent.click(
      screen.getByRole('button', { name: '“책상용 이어폰 거치대”' }),
    );
    expect(composer().value).toBe(
      '아기 고양이 키링, 40mm, 책상용 이어폰 거치대',
    );
  });

  it('비회원이 보낸 글은 조건 글로 들고 있고, 파일을 올리면 이 글로 채운다고 답하며 로그인을 안내한다', () => {
    const calls = fakeBackend({});
    render(<QuoteStart />);
    sendText('흰색으로 5개');

    expect(composer().value).toBe('');
    expect(within(log()).getByText('흰색으로 5개')).toBeTruthy();
    expect(
      within(log()).getByText('파일을 올리면 이 글로 조건을 채워드려요'),
    ).toBeTruthy();
    // 작업 API는 회원 고객만 써서 말로 만들기를 부르지 않는다
    expect(
      within(log()).getByRole('link', { name: '로그인' }).getAttribute('href'),
    ).toBe('/login?next=%2Fquote%2Fnew');
    expect(calls).toHaveLength(0);
    expect(screen.queryByRole('group', { name: '눌러서 채우기' })).toBeNull();
  });

  it('회원 고객이 파일 없이 쓴 글은 말로 만들기로 읽고, 이대로 만들기를 누르면 빈 견적을 만들어 작업 번호를 적고 제작 조건으로 간다', async () => {
    customer();
    const server = sseBackend({
      [INTERPRET]: () => json(200, interpretation()),
      'POST /api/v1/model-jobs': () => json(202, modelJob()),
      'GET /api/v1/model-jobs/mjb_1': () => json(200, modelJob()),
      'POST /api/v1/quotes': () => json(201, { quoteNo: 'Q-261106-0001' }),
    });
    render(<QuoteStart />);
    sendText('아기 고양이 키링 만들어 줘');

    expect(within(log()).getByText('아기 고양이 키링 만들어 줘')).toBeTruthy();
    await screen.findByRole('heading', { name: '이렇게 만들게요' });
    expect(server.calls[0]?.body).toEqual({
      text: '아기 고양이 키링 만들어 줘',
      sourceFileId: null,
    });
    // 확인 카드를 본 뒤에는 더 바꿀 점을 적는다 (처음 글에 덧붙여 다시 읽는다)
    expect(composer().placeholder).toBe('더 바꾸고 싶은 점을 적어주세요');

    fireEvent.click(screen.getByRole('button', { name: /이대로 만들기/ }));
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith('/quotes/Q-261106-0001/edit'),
    );
    // 모양 글은 요청 글로 넘기지 않는다 (모델이 생긴 뒤 조건 해석이 읽지 않게)
    expect(server.calls.find((c) => c.path === '/api/v1/quotes')?.body).toEqual(
      { items: [] },
    );
    expect(readGenRecord('Q-261106-0001')).toMatchObject({
      versions: [],
      job: { jobId: 'mjb_1', text: '아기 고양이 키링 만들어 줘' },
    });
  });

  it('확인 카드 뒤에 더 쓴 글은 합쳐서 다시 읽고, 말풍선은 보낸 차례대로 나눠 보인다', async () => {
    customer();
    const server = sseBackend({
      [INTERPRET]: () => json(200, interpretation()),
      'POST /api/v1/model-jobs': () => json(202, modelJob()),
      'GET /api/v1/model-jobs/mjb_1': () => json(200, modelJob()),
      'POST /api/v1/quotes': () => json(201, { quoteNo: 'Q-261111-0001' }),
    });
    render(<QuoteStart />);
    sendText('귀여운 하늘다람쥐 만들어줘');
    await screen.findByRole('heading', { name: '이렇게 만들게요' });

    sendText('꼬리는 크게');
    await waitFor(() => expect(server.calls).toHaveLength(2));
    sendText('새 모델로 만들어줘');
    await waitFor(() => expect(server.calls).toHaveLength(3));
    await screen.findByRole('heading', { name: '이렇게 만들게요' });

    // 해석 API는 앞 회차를 기억하지 않아 합친 글을 보낸다
    expect(server.calls[2]?.body).toEqual({
      text: '귀여운 하늘다람쥐 만들어줘 꼬리는 크게 새 모델로 만들어줘',
      sourceFileId: null,
    });
    // 말풍선은 합친 글 하나가 아니라 보낸 글마다 (QA '컨텍스트가 계속 쌓여서 입력됨')
    expect(
      within(log())
        .getAllByText(/^보낸 글:/)
        .map((label) => label.parentElement?.textContent),
    ).toEqual([
      '보낸 글: 귀여운 하늘다람쥐 만들어줘',
      '보낸 글: 꼬리는 크게',
      '보낸 글: 새 모델로 만들어줘',
    ]);
    expect(
      within(log()).queryByText(
        '귀여운 하늘다람쥐 만들어줘 꼬리는 크게 새 모델로 만들어줘',
      ),
    ).toBeNull();

    // 견적 화면으로 넘어가도 나눈 글을 적어 두어 말풍선이 그대로다
    fireEvent.click(screen.getByRole('button', { name: /이대로 만들기/ }));
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(readGenRecord('Q-261111-0001')?.job).toMatchObject({
      text: '귀여운 하늘다람쥐 만들어줘 꼬리는 크게 새 모델로 만들어줘',
      parts: [
        '귀여운 하늘다람쥐 만들어줘',
        '꼬리는 크게',
        '새 모델로 만들어줘',
      ],
    });
  });

  it('회원 고객의 색 · 조건 글은 조건 글로 들고 있다가 견적 요청 글로 넘긴다', async () => {
    customer();
    const server = sseBackend({
      [INTERPRET]: () =>
        json(
          200,
          interpretation({
            kind: 'UNSUPPORTED',
            plan: null,
            warnings: [{ code: 'ORDER_OPTION', message: '' }],
          }),
        ),
      'POST /api/v1/quotes': () => json(201, { quoteNo: 'Q-9' }),
    });
    const { rerender } = render(<QuoteStart />);
    sendText('5개 주세요');

    await within(log()).findByText('모델이 생기면 이 글로 조건을 채워드려요');
    expect(within(log()).getAllByText('5개 주세요')).toHaveLength(1);
    expect(screen.queryByText('조건은 제작 조건에서 골라요')).toBeNull();

    uploads.items = [DONE];
    rerender(<QuoteStart />);
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(server.calls.find((c) => c.path === '/api/v1/quotes')?.body).toEqual(
      { items: [{ fileId: 'fil_1' }], requestText: '5개 주세요' },
    );
  });

  it('제작 조건 탭에서 보내도 AI 대화 탭으로 돌아와 답을 보여 준다', () => {
    render(<QuoteStart />);
    fireEvent.click(screen.getByRole('tab', { name: '제작 조건' }));
    fireEvent.change(composer(), { target: { value: '금요일까지' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });

    expect(
      screen
        .getByRole('tab', { name: /AI 대화/ })
        .getAttribute('aria-selected'),
    ).toBe('true');
    expect(within(log()).getByText('금요일까지')).toBeTruthy();
  });

  it('데스크톱에서 AI 대화 탭을 마우스로 누르면 입력창으로 포커스를 옮긴다 (처음 열 때 · 키보드 · 터치 화면은 그대로)', () => {
    let fine = true;
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(pointer: fine)' ? fine : false,
    }));
    try {
      render(<QuoteStart />);
      const chatTab = screen.getByRole('tab', { name: /AI 대화/ });
      expect(document.activeElement).not.toBe(composer());

      // 키보드로 고르면(Enter · Space, detail 0) 탭에 둔다
      chatTab.focus();
      fireEvent.click(chatTab, { detail: 0 });
      expect(document.activeElement).toBe(chatTab);
      // 제작 조건 탭을 눌러도 옮기지 않는다
      const conditionsTab = screen.getByRole('tab', { name: '제작 조건' });
      fireEvent.click(conditionsTab, { detail: 1 });
      expect(document.activeElement).not.toBe(composer());

      fireEvent.click(chatTab, { detail: 1 });
      expect(document.activeElement).toBe(composer());

      // 터치 화면은 화면 키보드가 대화를 가리므로 옮기지 않는다
      fine = false;
      conditionsTab.focus();
      fireEvent.click(chatTab, { detail: 1 });
      expect(document.activeElement).not.toBe(composer());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('모델이 없을 때 제작 조건 탭은 채울 네 가지를 미리 보여 준다', () => {
    render(<QuoteStart />);
    fireEvent.click(screen.getByRole('tab', { name: '제작 조건' }));
    const conditions = panel();

    expect(
      within(conditions).getByRole('heading', {
        name: '모델이 생기면 AI가 채워드려요',
      }),
    ).toBeTruthy();
    expect(
      within(conditions)
        .getAllByRole('listitem')
        .map((item) => item.querySelector('p')?.textContent),
    ).toEqual(['재질', '수량', '후처리', '희망 수령일']);
    // 'AI가 채워요'는 제목에만 두고 줄마다 되풀이하지 않는다 (5장 37번)
    expect(within(conditions).queryByText('AI가 채워요')).toBeNull();
  });

  it('파일이 다 올라가면 모델 없이 보낸 글을 요청 글로 넘겨 견적을 만들고 제작 조건으로 간다', async () => {
    const calls = fakeBackend({
      'POST /api/v1/quotes': () => json(201, { quoteNo: 'Q-261103-0001' }),
    });
    const { rerender } = render(<QuoteStart />);
    fireEvent.change(composer(), { target: { value: '흰색으로 5개' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });
    fireEvent.change(composer(), { target: { value: '금요일까지' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });

    uploads.items = [DONE];
    rerender(<QuoteStart />);

    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith('/quotes/Q-261103-0001/edit'),
    );
    expect(calls.find((c) => c.path === '/api/v1/quotes')?.body).toEqual({
      items: [{ fileId: 'fil_1' }],
      requestText: '흰색으로 5개\n금요일까지',
    });
  });

  it('보내지 않고 입력창에 남은 글도 요청 글로 넘긴다 (파일이 다 올라가면 바로 넘어가 사라지므로)', async () => {
    const calls = fakeBackend({
      'POST /api/v1/quotes': () => json(201, { quoteNo: 'Q-3' }),
    });
    const { rerender } = render(<QuoteStart />);
    fireEvent.change(composer(), { target: { value: '흰색으로 5개' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });
    fireEvent.change(composer(), { target: { value: '표면은 매끈하게' } });

    uploads.items = [DONE];
    rerender(<QuoteStart />);

    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(calls[0].body).toEqual({
      items: [{ fileId: 'fil_1' }],
      requestText: '흰색으로 5개\n표면은 매끈하게',
    });
  });

  it('보낸 글이 없으면 요청 글 없이 견적을 만든다', async () => {
    const calls = fakeBackend({
      'POST /api/v1/quotes': () => json(201, { quoteNo: 'Q-2' }),
    });
    uploads.items = [DONE];
    render(<QuoteStart />);

    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(calls[0].body).toEqual({ items: [{ fileId: 'fil_1' }] });
  });

  it('다시 온 고객: AI 대화 탭 맨 위에 최근 견적, 그 아래 새로 만들 것도 말해 달라는 인사와 예시 칩 2개', () => {
    returningCustomer();
    render(<QuoteStart />);

    const recentCard = within(panel()).getByRole('region', {
      name: '최근 견적 이어 하기',
    });
    expect(recentCard.textContent).toContain('Q-261012-0003');
    expect(
      recentCard.compareDocumentPosition(
        within(panel()).getByText('새로 만들 것도 말해주세요'),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // 늦게 불러온 최근 견적이 새 메시지처럼 읽히지 않게 알림 영역 밖에 둔다
    expect(log().contains(recentCard)).toBe(false);
    expect(
      within(screen.getByRole('group', { name: '눌러서 채우기' })).getAllByRole(
        'button',
      ),
    ).toHaveLength(2);
  });

  it('최근 견적을 불러오는 동안은 인사 · 예시를 비워 둔다(처음 온 고객 인사가 깜빡이지 않게)', () => {
    recent.value = null;
    render(<QuoteStart />);

    expect(panel().textContent).toBe('');
    expect(screen.queryByRole('group', { name: '눌러서 채우기' })).toBeNull();
    expect(composer().disabled).toBe(false);
  });

  it('최근 견적이 보낸 글보다 늦게 오면 대화를 맨 아래로 내리고, 보낸 글이 없으면 그대로 둔다', () => {
    // jsdom은 스크롤하지 않아 scrollTop에 값을 넣는지만 본다
    const scrolled = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
      configurable: true,
      get: () => 0,
      set: scrolled,
    });
    const loaded = (): RecentQuotes => ({ quotes: [], loadedAt: 0 });
    try {
      recent.value = null;
      const first = render(<QuoteStart />);
      scrolled.mockClear();
      recent.value = loaded();
      first.rerender(<QuoteStart />);
      expect(scrolled).not.toHaveBeenCalled();
      first.unmount();

      recent.value = null;
      const second = render(<QuoteStart />);
      fireEvent.change(composer(), { target: { value: '흰색으로 5개' } });
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      scrolled.mockClear();
      recent.value = loaded();
      second.rerender(<QuoteStart />);
      expect(scrolled).toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollTop');
    }
  });
});
