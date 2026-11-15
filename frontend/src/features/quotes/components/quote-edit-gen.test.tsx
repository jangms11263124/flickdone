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
  readMadeFile,
  readPrepHold,
} from '@/features/model-jobs/utils/gen-limit';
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
/** 모델 준비 제목 (확정 전 말로 만들기가 있으면 여기에 머문다) */
const prepHeading = () =>
  screen.getByRole('heading', { level: 1, name: '무엇을 만들까요?' });
const log = () => screen.getByRole('log', { name: 'AI 대화' });
const send = (text: string) => {
  fireEvent.change(composer(), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: '보내기' }));
};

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

describe('QuoteEdit 말로 만들기 (S15P31D110-236, 2차 QA 30 · 32 · 34번)', () => {
  it('파일 없이 시작한 빈 견적: 모델 준비에 머물며 미리보기에 ○ → △ → □ 로딩, 진행 카드와 그만 만들기는 AI 대화에 둔다', async () => {
    rememberJob();
    renderScreen();

    const chip = await within(
      await screen.findByRole('list', {
        name: '올린 파일',
      }),
    ).findByRole('button', { name: /아기 고양이 피규어/ });
    expect(chip.getAttribute('aria-current')).toBe('true');
    expect(chip.getAttribute('aria-label')).toContain('만드는 중');
    expect(prepHeading()).toBeTruthy();
    expect(screen.queryByRole('tab')).toBeNull();
    // 모델 준비에는 아래 바(견적 받기)가 없다
    expect(screen.queryByRole('button', { name: /견적 받기/ })).toBeNull();

    // 미리보기는 로딩 그림과 한 줄만
    const preview = screen.getByRole('region', { name: '미리보기' });
    await within(preview).findByText('모양을 만들고 있어요');
    expect(preview.querySelector('[data-shape-loader]')).toBeTruthy();
    expect(
      within(preview).queryByRole('button', { name: '그만 만들기' }),
    ).toBeNull();

    // 진행 카드(진행 막대 · 그만 만들기)는 대화에
    expect(within(log()).getByText(TEXT)).toBeTruthy();
    // 접수한 뒤에도 무엇을 만들기로 했는지(AI 확인 글)를 대화에 남긴다 (4차 QA 18번)
    expect(within(log()).getByText('이렇게 만들게요')).toBeTruthy();
    expect(
      within(log()).getByText(/앉아 있는 아기 고양이 피규어를 새로 만들고/),
    ).toBeTruthy();
    expect(
      within(log()).getByRole('heading', { name: '모양을 만들고 있어요' }),
    ).toBeTruthy();
    expect(
      within(log()).getByRole('button', { name: '그만 만들기' }),
    ).toBeTruthy();
    expect(composer().disabled).toBe(true);
  });

  it("다 만든 모양은 대화의 결과 카드에서 확정하고, 확정해도 모델 준비에 머물다 '제작 조건 고르기'로 넘어간다", async () => {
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

    const proceed = await within(
      await screen.findByRole('log', { name: 'AI 대화' }),
    ).findByRole('button', {
      name: /이 모양으로 진행/,
    });
    expect(proceed.closest('footer')).toBeNull();
    expect(genChip()?.getAttribute('aria-label')).toContain('확정 필요');
    // 다 만든 뒤에도 글 · AI 확인 글 · 결과 카드 차례로 남는다 (4차 QA 18번)
    expect(within(log()).getByText('이렇게 만들게요')).toBeTruthy();
    expect(
      within(log()).getByText(/앉아 있는 아기 고양이 피규어를 새로 만들고/),
    ).toBeTruthy();
    // 처음 모양만 있으면 '누르고 있으면 처음 모양' 단추는 없다
    expect(screen.queryByRole('button', { name: /누르고 있으면/ })).toBeNull();
    expect(readGenRecord('Q-1')?.versions).toHaveLength(1);

    fireEvent.click(proceed);
    await waitFor(() =>
      expect(
        server.calls.find((c) => c.path === '/api/v1/quotes/Q-1/items')?.body,
      ).toEqual({ fileId: 'fil_1' }),
    );
    // 넣은 파일 칩을 고르고 모델 준비에 머문다
    await waitFor(() =>
      expect(
        within(chips())
          .getByRole('button', { name: 'bracket.stl 올림' })
          .getAttribute('aria-current'),
      ).toBe('true'),
    );
    expect(prepHeading()).toBeTruthy();
    expect(genChip()).toBeNull();
    expect(readGenRecord('Q-1')).toBeNull();
    // 확정한 뒤에도 1개 제한을 지킨다: 그 파일을 고른 채로는 새로 만들지 못한다
    expect(readMadeFile('Q-1')).toBe('fil_1');
    expect(composer().disabled).toBe(true);
    expect(screen.getByText('최대 1개만 만들 수 있어요')).toBeTruthy();
    // 더 만들 수 없어 만들기를 권하는 첫 안내도 두지 않는다
    expect(screen.queryByText('만들고 싶은 모양을 적어주세요')).toBeNull();
    // 새로고침해도 모델 준비로 다시 열도록 이 탭에 적어 둔다
    expect(readPrepHold('Q-1')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '제작 조건 고르기' }));
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: '조건을 고르고 견적을 받아주세요',
      }),
    ).toBeTruthy();
    expect(readPrepHold('Q-1')).toBe(false);
  });

  it('말로 만든 모델이 없으면 모델 준비에서 보낸 글로 새로 만들고, 칩 줄에 그 칩을 더한 채 모델 준비에 머문다', async () => {
    const server = renderScreen({
      'POST /api/v1/model-jobs/interpret': () => json(200, genInterpretation()),
    });

    await screen.findByRole('heading', { level: 1, name: '무엇을 만들까요?' });
    expect(composer().placeholder).toBe('만들고 싶은 모양을 적어주세요');
    send(TEXT);
    await screen.findByRole('heading', { name: '이렇게 만들게요' });
    expect(
      server.calls.find((c) => c.path === '/api/v1/model-jobs/interpret')?.body,
    ).toEqual({ text: TEXT, sourceFileId: null });
    expect(
      server.calls.some((c) => c.path === '/api/v1/quotes/Q-1/interpret'),
    ).toBe(false);
    expect(genChip()?.getAttribute('aria-current')).toBe('true');
    expect(prepHeading()).toBeTruthy();
  });

  it("말로 만든 모델이 있으면 파일 칩을 고른 동안 대화를 막고, 확정 전 '제작 조건 고르기'는 잠깐 안내만 띄운다 (1개 제한)", async () => {
    rememberJob();
    job = succeededJob();
    quote = oneFileQuote();
    const server = renderScreen({
      'POST /api/v1/model-jobs/interpret': () =>
        json(200, genInterpretation({ kind: 'SHAPE_EDIT' })),
    });
    await within(
      await screen.findByRole('log', { name: 'AI 대화' }),
    ).findByRole('button', { name: /이 모양으로 진행/ });
    expect(prepHeading()).toBeTruthy();

    // 파일 칩을 고르면 대화 칸 전체를 덮어 막는다(올린 파일을 말로 고치지 않고, 새로 만들기는 1개까지, 4차 QA 2번)
    fireEvent.click(
      within(chips()).getByRole('button', { name: 'bracket.stl 올림' }),
    );
    expect(composer().disabled).toBe(true);
    expect(
      screen.getByText('다른 파일을 보는 동안은 대화할 수 없어요'),
    ).toBeTruthy();
    expect(screen.queryByText('최대 1개만 만들 수 있어요')).toBeNull();

    // 확정하지 않은 말로 만들기가 있으면 넘어가지 않고 잠깐 안내한다
    fireEvent.click(screen.getByRole('button', { name: '제작 조건 고르기' }));
    expect(
      screen.getByText('말로 만든 모델을 확정해주세요').getAttribute('role'),
    ).toBe('status');
    expect(prepHeading()).toBeTruthy();

    // 말로 만드는 칩을 고르면 그 모델을 고친다
    fireEvent.click(genChip()!);
    expect(composer().disabled).toBe(false);
    send('귀를 크게');
    await waitFor(() =>
      expect(
        server.calls.find((c) => c.path === '/api/v1/model-jobs/interpret')
          ?.body,
      ).toEqual({
        text: '귀를 크게',
        sourceFileId: null,
        sourceJobId: 'mjb_1',
      }),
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

    send('다른 고양이로 다시 만들어줘');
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
    // 칩은 빈 채로 남고 입력창이 새 글을 받는다
    expect(genChip()).not.toBeNull();
    expect(composer().placeholder).toBe('만들고 싶은 모양을 적어주세요');
    await waitFor(() => expect(document.activeElement).toBe(composer()));

    answer = genInterpretation();
    send(TEXT);
    await screen.findByRole('heading', { name: '이렇게 만들게요' });
    expect(
      server.calls
        .filter((c) => c.path === '/api/v1/model-jobs/interpret')
        .at(-1)?.body,
    ).toEqual({ text: TEXT, sourceFileId: null });
  });

  it("만드는 동안 다른 파일을 봐도 되고, 그동안 다 만들면 칩에 점 · '다 만들었어요' 알림, '보기'로 그 모델로 간다", async () => {
    rememberJob();
    quote = oneFileQuote();
    const server = renderScreen();

    await within(
      await screen.findByRole('list', { name: '올린 파일' }),
    ).findByRole('button', { name: /아기 고양이 피규어/ });
    fireEvent.click(
      within(chips()).getByRole('button', { name: 'bracket.stl 올림' }),
    );
    await waitFor(() => expect(server.open()).toBeGreaterThan(0));
    expect(prepHeading()).toBeTruthy();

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
    expect(prepHeading()).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.queryByRole('region', {
          name: '아기 고양이 피규어를 다 만들었어요',
        }),
      ).toBeNull(),
    );
    expect(
      within(chips()).queryByRole('button', { name: /새 결과/ }),
    ).toBeNull();
  });

  it("말로 만드는 칩을 빼도 '제작 조건 고르기'를 누를 때까지 모델 준비에 머문다", async () => {
    rememberJob();
    job = succeededJob();
    quote = oneFileQuote();
    renderScreen();
    await within(
      await screen.findByRole('log', { name: 'AI 대화' }),
    ).findByRole('button', { name: /이 모양으로 진행/ });

    fireEvent.click(
      screen.getByRole('button', { name: '아기 고양이 피규어 빼기' }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: '대화로 만든 모양을 뺄까요?',
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '빼기' }));

    await waitFor(() => expect(genChip()).toBeNull());
    expect(prepHeading()).toBeTruthy();
    // 말로 만든 모델이 없어졌으니 다시 만들 수 있다
    fireEvent.click(
      within(chips()).getByRole('button', { name: 'bracket.stl 올림' }),
    );
    expect(composer().disabled).toBe(false);
    expect(readPrepHold('Q-1')).toBe(true);
  });

  it('비회원은 모델 준비의 AI 대화 칸을 로그인 덮개가 가린다', async () => {
    useSessionStore.setState({ status: 'guest', user: null } as Parameters<
      typeof useSessionStore.setState
    >[0]);
    renderScreen();

    await screen.findByRole('heading', { level: 1, name: '무엇을 만들까요?' });
    expect(
      screen.getAllByText('대화로 만들려면 로그인해주세요').length,
    ).toBeGreaterThan(0);
    expect(
      screen.getByRole('link', { name: '로그인' }).getAttribute('href'),
    ).toBe('/login?next=%2Fquotes%2FQ-1%2Fedit');
    expect(document.querySelector('[inert]')?.contains(composer())).toBe(true);
    expect(composer().disabled).toBe(true);
  });

  it('확정 전 말로 만든 모델이 있으면 마지막 파일을 빼도 견적을 지우지 않고(keepQuote) 이 화면에 남는다', async () => {
    rememberJob();
    quote = oneFileQuote();
    const server = renderScreen({
      'DELETE /api/v1/quotes/Q-1/items/1': () => {
        quote = { ...quote, items: [] };
        return json(200, quote);
      },
    });

    // 확정 전 말로 만들기가 있어 모델 준비 칩 줄에서 파일 칩의 ✕로 뺀다
    await screen.findByRole('list', { name: '올린 파일' });
    fireEvent.click(
      await screen.findByRole('button', { name: 'bracket.stl 빼기' }),
    );
    const dialog = within(
      await screen.findByRole('dialog', { name: '파일을 삭제할까요?' }),
    );
    // 견적은 남으므로 견적 삭제를 알리지 않는다
    expect(dialog.queryByText(/작성 중 견적도 삭제돼요/)).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: '삭제하기' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(server.calls.find((c) => c.method === 'DELETE')?.path).toBe(
      '/api/v1/quotes/Q-1/items/1?keepQuote=true',
    );
    expect(router.replace).not.toHaveBeenCalled();
    expect(genChip()).toBeTruthy();
    expect(prepHeading()).toBeTruthy();
  });
});
