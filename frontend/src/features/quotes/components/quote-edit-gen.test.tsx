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
import { BufferGeometry } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { json, type BackendCall } from '@/lib/api/test-backend';
import { useSessionStore } from '@/features/auth/stores/session-store';
import type { ModelJob } from '@/features/model-jobs/api/model-jobs-api';
import {
  readGenRecord,
  writeGenRecord,
} from '@/features/model-jobs/utils/gen-session';
import {
  interpretation as genInterpretation,
  modelJob,
  succeededJob,
} from '@/features/model-jobs/utils/test-model-job';
import { sseBackend } from '@/lib/api/test-sse';
import type { DraftQuote } from '../api/quotes-api';
import { draftQuote, finishes, materials } from '../utils/test-interpret';
import { QuoteEdit } from './quote-edit';

// router는 그릴 때마다 같은 것이어야 한다 (견적 다시 읽기가 router에 묶여 있다)
const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  useParams: () => ({ quoteNo: 'Q-1' }),
  usePathname: () => '/quotes/Q-1/edit',
}));
vi.mock('next/dynamic', () => ({
  default: () =>
    function Scene() {
      return <div data-testid="scene" />;
    },
}));
// 3D 뷰어의 파일 해석은 따로 시험한다 (parse-model.test). 여기서는 모양 하나를 돌려준다
vi.mock('@/features/model-viewer/utils/parse-model', () => ({
  parseModel: async () => ({ geometry: new BufferGeometry() }),
}));

const RUNNING = modelJob({
  status: 'GPU_RUNNING',
  stage: 'GENERATING_SHAPE',
  startedAt: '2026-11-03T05:15:00.000Z',
});
const TEXT = '아기 고양이 키링 만들어 줘';

/** 파일 없이 시작해 '이대로 만들기'로 만든 빈 견적 */
const emptyQuote = (): DraftQuote => ({ ...draftQuote(), items: [] });
/** 재질 · 수량을 고른 파일 하나 */
const oneFileQuote = (): DraftQuote => {
  const quote = draftQuote();
  return { ...quote, items: [quote.items[0]] };
};

/** 첫 화면 '이대로 만들기' 뒤처럼 이 탭에 작업 번호를 적어 둔다 */
function rememberJob() {
  writeGenRecord('Q-1', {
    versions: [],
    job: { jobId: 'mjb_1', text: TEXT, interpretation: genInterpretation() },
    selected: 0,
  });
}

let job: ModelJob;
let quote: DraftQuote;

function renderScreen(
  routes: Record<string, (call: BackendCall) => Response> = {},
) {
  const server = sseBackend({
    'GET /api/v1/quotes/Q-1': () => json(200, quote),
    'GET /api/v1/materials': () => json(200, { items: materials }),
    'GET /api/v1/finishes': () => json(200, { items: finishes }),
    'GET /api/v1/files/fil_1/analysis': () =>
      json(200, { status: 'SUCCEEDED', bboxMm: { x: 1, y: 1, z: 1 } }),
    'POST /api/v1/quotes/Q-1/estimate': () => json(503, {}),
    'GET /api/v1/model-jobs/mjb_1': () => json(200, job),
    'GET /api/v1/model-jobs/mjb_1/preview-url': () =>
      json(200, {
        previewGlbUrl: 'https://storage.example/mjb_1/preview.glb',
        bakedGlbUrl: null,
        conceptImageUrl: null,
        expiresAt: '2099-01-01T00:00:00.000Z',
      }),
    'GET /mjb_1/preview.glb': () => new Response(new ArrayBuffer(8)),
    ...routes,
  });
  render(<QuoteEdit />);
  return server;
}

const composer = () =>
  screen.getByRole('textbox', {
    name: 'AI에게 보낼 글',
  }) as HTMLTextAreaElement;
const chips = () => screen.getByRole('list', { name: '올린 파일' });
/** 말로 만드는 모델 칩 (고르면 ✕ '… 빼기'도 생겨 이름으로 찾지 않는다) */
const genChip = () =>
  chips().querySelector<HTMLButtonElement>('[data-gen-chip]');
const chatTab = () => screen.getByRole('tab', { name: /AI 대화/ });
const finalize = () => screen.getByRole('button', { name: /견적 받기/ });

beforeEach(() => {
  setAccessToken('token');
  useSessionStore.setState({
    status: 'authenticated',
    user: {
      publicId: 'usr_1',
      email: 'test@example.test',
      name: null,
      role: 'CUSTOMER',
    },
  } as Parameters<typeof useSessionStore.setState>[0]);
  job = RUNNING;
  quote = emptyQuote();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe('QuoteEdit 말로 만들기 (S15P31D110-236)', () => {
  it('파일 없이 시작한 빈 견적: 적어 둔 작업을 되살려 만드는 중을 보이고, 그 모델 입력창과 견적 받기를 잠그며 까닭을 보인다', async () => {
    rememberJob();
    renderScreen();

    const chip = await within(
      await screen.findByRole('list', {
        name: '올린 파일',
      }),
    ).findByRole('button', { name: /아기 고양이 피규어/ });
    expect(chip.getAttribute('aria-current')).toBe('true');
    expect(chip.textContent).toContain('만드는 중');
    expect(chatTab().getAttribute('aria-selected')).toBe('true');

    const log = screen.getByRole('log', { name: 'AI 대화' });
    expect(within(log).getByText(TEXT)).toBeTruthy();
    await within(log).findByText('만들기 시작했어요');
    expect(within(log).getByRole('status').textContent).toContain(
      '모양을 만들고 있어요',
    );
    expect(within(log).getByRole('status').querySelector('svg')).toBeTruthy();

    expect(composer().disabled).toBe(true);
    expect(screen.queryByText('다 만들면 대화로 고칠 수 있어요')).toBeNull();
    expect(finalize().matches(':disabled')).toBe(true);
    expect(
      screen.getAllByText('모양을 다 만들 때까지 기다려주세요').length,
    ).toBeGreaterThan(0);
  });

  it('다 만든 모양은 하단에서 확정하고 품목으로 넣은 뒤 제작 조건 탭으로 간다', async () => {
    rememberJob();
    job = succeededJob();
    const added = draftQuote().items[0];
    const server = renderScreen({
      'POST /api/v1/model-jobs/mjb_1/accept': () =>
        json(200, { fileId: 'fil_1' }),
      'POST /api/v1/quotes/Q-1/items': () => {
        quote = { ...quote, items: [added] };
        return json(201, quote);
      },
    });

    const proceed = await screen.findByRole('button', {
      name: /이 모양으로 진행/,
    });
    expect(proceed.closest('footer')).toBeTruthy();
    expect(proceed.parentElement?.className).toContain('grid-cols-2');
    expect(
      screen.getByRole('region', { name: 'AI 대화 스크롤' }).tabIndex,
    ).toBe(0);
    expect(
      within(screen.getByRole('log', { name: 'AI 대화' })).queryByRole(
        'button',
        { name: /이 모양으로 진행/ },
      ),
    ).toBeNull();
    expect(chips().textContent).toContain('확정 필요');
    expect(
      screen.getAllByText('아기 고양이 피규어 모양을 확정해주세요').length,
    ).toBeGreaterThan(0);
    // 처음 모양만 있으면 '누르고 있으면 처음 모양' 단추는 없다
    expect(screen.queryByRole('button', { name: /누르고 있으면/ })).toBeNull();
    expect(readGenRecord('Q-1')?.versions).toHaveLength(1);

    fireEvent.click(proceed);
    await waitFor(() =>
      expect(
        server.calls.find((c) => c.path === '/api/v1/quotes/Q-1/items')?.body,
      ).toEqual({ fileId: 'fil_1' }),
    );
    await waitFor(() =>
      expect(
        chips()
          .querySelector('[data-item-no="1"]')
          ?.getAttribute('aria-current'),
      ).toBe('true'),
    );
    expect(
      screen
        .getByRole('tab', { name: /제작 조건/ })
        .getAttribute('aria-selected'),
    ).toBe('true');
    expect(within(chips()).queryByText(/아기 고양이/)).toBeNull();
    expect(readGenRecord('Q-1')).toBeNull();
  });

  it("'추가 ▾ → 말로 만들기'로 빈 칩을 열고, 보낸 글은 조건 해석이 아니라 말로 만들기로 읽는다", async () => {
    quote = oneFileQuote();
    const server = renderScreen({
      'POST /api/v1/model-jobs/interpret': () => json(200, genInterpretation()),
    });

    const add = await screen.findByRole('button', { name: '추가' });
    fireEvent.keyDown(add, { key: 'Enter' });
    fireEvent.click(
      await screen.findByRole('menuitem', { name: '대화로 만들기' }),
    );

    const chip = within(chips()).getByRole('button', { name: '대화로 만들기' });
    expect(chip.getAttribute('aria-current')).toBe('true');
    // 모델 칸과 AI 대화 맨 위에 할 일을 둔다
    expect(
      within(screen.getByRole('tabpanel', { name: /AI 대화/ })).getByText(
        '만들고 싶은 모양을 적어주세요',
      ),
    ).toBeTruthy();
    expect(composer().placeholder).toBe('만들고 싶은 모양을 적어주세요');
    // 아무것도 하지 않은 칩은 견적 받기를 막지 않는다
    expect(screen.queryByText(/만들 내용을 확인해주세요/)).toBeNull();

    fireEvent.change(composer(), { target: { value: TEXT } });
    fireEvent.click(screen.getByRole('button', { name: '보내기' }));
    await screen.findByRole('heading', { name: '이렇게 만들게요' });
    expect(
      server.calls.find((c) => c.path === '/api/v1/model-jobs/interpret')?.body,
    ).toEqual({ text: TEXT, sourceFileId: null });
    expect(
      server.calls.some((c) => c.path === '/api/v1/quotes/Q-1/interpret'),
    ).toBe(false);
    expect(chips().textContent).toContain('확인 필요');
    expect(
      screen.getAllByText(/만들 내용을 확인해주세요/).length,
    ).toBeGreaterThan(0);

    // ✕로 빼면 한 번 묻고, 빼면 칩이 없어진다
    fireEvent.click(
      within(chips()).getByRole('button', { name: /아기 고양이 피규어 빼기/ }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: '대화로 만든 모양을 뺄까요?',
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '빼기' }));
    await waitFor(() =>
      expect(within(chips()).queryByText(/아기 고양이/)).toBeNull(),
    );
  });

  it("다 만든 뒤 새로 만들기를 적으면 '새로운 모델 만들기'로 모양만 빼고 칩은 열어 둔 채 새 글을 원본 없이 보낸다 (369)", async () => {
    rememberJob();
    job = succeededJob();
    const message = '새로 만들려면 지금 모양을 뺀 뒤 다시 적어 주세요.';
    let answer = genInterpretation({
      kind: 'UNSUPPORTED',
      plan: null,
      questionsKo: [],
      summaryKo: message,
      warnings: [{ code: 'NEW_MODEL_NEEDS_RESET', message }],
    });
    const server = renderScreen({
      'POST /api/v1/model-jobs/interpret': () => json(200, answer),
    });
    await screen.findByRole('button', { name: /이 모양으로 진행/ });

    fireEvent.change(composer(), {
      target: { value: '다른 고양이로 다시 만들어줘' },
    });
    fireEvent.click(screen.getByRole('button', { name: '보내기' }));
    await screen.findByRole('heading', { name: '지금 모양을 고치는 중이에요' });
    // 다 만든 모양이 있으면 그 모양을 고치는 글로 보낸다
    expect(
      server.calls.find((c) => c.path === '/api/v1/model-jobs/interpret')?.body,
    ).toEqual({
      text: '다른 고양이로 다시 만들어줘',
      sourceFileId: null,
      sourceJobId: 'mjb_1',
    });

    fireEvent.click(screen.getByRole('button', { name: '새로운 모델 만들기' }));
    const dialog = await screen.findByRole('dialog', {
      name: '대화로 만든 모양을 뺄까요?',
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '빼기' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: /이 모양으로 진행/ }),
      ).toBeNull(),
    );
    // 칩은 빈 채로 남고 입력창이 새 글을 받는다('추가 ▾ → 말로 만들기'로 다시 열지 않아도 된다)
    expect(genChip()).not.toBeNull();
    expect(composer().placeholder).toBe('만들고 싶은 모양을 적어주세요');
    await waitFor(() => expect(document.activeElement).toBe(composer()));

    answer = genInterpretation();
    fireEvent.change(composer(), { target: { value: TEXT } });
    fireEvent.click(screen.getByRole('button', { name: '보내기' }));
    await screen.findByRole('heading', { name: '이렇게 만들게요' });
    expect(
      server.calls
        .filter((c) => c.path === '/api/v1/model-jobs/interpret')
        .at(-1)?.body,
    ).toEqual({ text: TEXT, sourceFileId: null });
  });

  it("다른 파일을 보는 동안 다 만들면 칩에 점 · '다 만들었어요' 알림, '보기'로 그 모델 · AI 대화로 간다", async () => {
    rememberJob();
    quote = oneFileQuote();
    const server = renderScreen();

    await within(
      await screen.findByRole('list', { name: '올린 파일' }),
    ).findByRole('button', { name: /아기 고양이 피규어/ });
    fireEvent.click(chips().querySelector('[data-item-no="1"]')!);
    await waitFor(() => expect(server.open()).toBeGreaterThan(0));

    job = succeededJob();
    await act(async () => server.push('MODEL_JOB_UPDATED'));

    const notice = await screen.findByRole('region', {
      name: '아기 고양이 피규어를 다 만들었어요',
    });
    expect(
      within(chips()).getByRole('button', { name: /새 결과/ }),
    ).toBeTruthy();

    fireEvent.click(within(notice).getByRole('button', { name: '보기' }));
    expect(genChip()?.getAttribute('aria-current')).toBe('true');
    expect(chatTab().getAttribute('aria-selected')).toBe('true');
    await waitFor(() =>
      expect(
        screen.queryByRole('region', {
          name: '아기 고양이 피규어를 다 만들었어요',
        }),
      ).toBeNull(),
    );
    expect(within(chips()).queryByText('새 결과')).toBeNull();
  });

  it('비회원이 말로 만들기를 열면 로그인을 안내하고 입력창을 잠근다', async () => {
    useSessionStore.setState({ status: 'guest', user: null } as Parameters<
      typeof useSessionStore.setState
    >[0]);
    quote = oneFileQuote();
    renderScreen();

    fireEvent.keyDown(await screen.findByRole('button', { name: '추가' }), {
      key: 'Enter',
    });
    fireEvent.click(
      await screen.findByRole('menuitem', { name: '대화로 만들기' }),
    );

    expect(
      screen.getByRole('link', { name: '로그인' }).getAttribute('href'),
    ).toBe('/login?next=%2Fquotes%2FQ-1%2Fedit');
    expect(composer().disabled).toBe(true);
    // 대화 카드와 입력창 아래 안내
    expect(screen.getAllByText('대화로 만들려면 로그인해주세요')).toHaveLength(
      2,
    );
  });
});
