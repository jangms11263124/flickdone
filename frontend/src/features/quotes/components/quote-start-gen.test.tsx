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
import { sseBackend } from '@/lib/api/test-sse';
import type { UploadItem } from '@/features/files/utils/upload-items';
import type { ModelJob } from '@/features/model-jobs/api/model-jobs-api';
import {
  readMadeFile,
  readMadeModel,
  writeMadeModel,
} from '@/features/model-jobs/utils/gen-limit';
import {
  markStartReload,
  readGenRecord,
  writeGenRecord,
} from '@/features/model-jobs/utils/gen-session';
import {
  interpretation as genInterpretation,
  modelJob,
  succeededJob,
} from '@/features/model-jobs/utils/test-model-job';
import { QuoteStart } from './quote-start';

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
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

const session = vi.hoisted(() => ({
  status: 'authenticated' as 'guest' | 'authenticated',
  user: { publicId: 'usr_1', role: 'CUSTOMER' } as {
    publicId: string;
    role: string;
  } | null,
}));
vi.mock('@/features/auth/hooks/use-session', () => ({
  useSession: () => session,
}));
vi.mock('../hooks/use-recent-quotes', () => ({
  useRecentQuotes: () => ({ quotes: [], loadedAt: 0 }),
}));

// 업로드는 훅 단위 시험이 맡고, 여기서는 올라간 파일 목록만 바꿔 끼운다
const uploads = vi.hoisted(() => ({ items: [] as UploadItem[] }));
vi.mock('@/features/files/hooks/use-model-uploads', async () => {
  const { summarizeUploads } =
    await import('@/features/files/utils/upload-items');
  return {
    useModelUploads: () => ({
      items: uploads.items,
      ...summarizeUploads(uploads.items),
      add: vi.fn(),
      retry: vi.fn(),
      remove: vi.fn(),
      removeProblems: vi.fn(),
      fail: vi.fn(),
      rename: vi.fn(),
      setUnit: vi.fn(),
      // 고르기만 한 파일은 '제작 조건 고르기' 때 올린다(fil_ + 키). 다 올린 파일은 그대로 (4차 QA 9번)
      uploadSelected: async () =>
        uploads.items.flatMap((item) => {
          if (item.status === 'selected')
            return [{ key: item.key, fileId: `fil_${item.key}` }];
          return item.fileId ? [{ key: item.key, fileId: item.fileId }] : [];
        }),
      fileOf: () => undefined,
      unitOf: () => undefined,
    }),
  };
});

const DONE: UploadItem = {
  key: '1',
  name: 'bracket.stl',
  sizeBytes: 1024,
  status: 'done',
  progress: 1,
  fileId: 'fil_1',
  message: null,
};

/** 고르기만 하고 아직 올리지 않은 파일 (4차 QA 9번: 단위를 확인한 뒤 '제작 조건 고르기'에서 올림) */
const SELECTED: UploadItem = {
  ...DONE,
  unit: 'MM',
  status: 'selected',
  progress: 0,
  fileId: null,
};

const RUNNING = modelJob({
  status: 'GPU_RUNNING',
  stage: 'GENERATING_SHAPE',
  startedAt: '2026-11-03T05:15:00.000Z',
});
const TEXT = '아기 고양이 키링 만들어 줘';

/** 새로고침 전처럼 이 탭에 접수한 작업을 적어 두고 새로고침 표시를 남긴다 */
function rememberJob() {
  markStartReload();
  writeGenRecord('new', {
    versions: [],
    job: { jobId: 'mjb_1', text: TEXT, interpretation: genInterpretation() },
    selected: 0,
  });
}

let job: ModelJob;

function renderScreen(
  routes: Record<string, (call: BackendCall) => Response> = {},
) {
  const server = sseBackend({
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
  render(<QuoteStart />);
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
const log = () => screen.getByRole('log', { name: 'AI 대화' });
const send = (text: string) => {
  fireEvent.change(composer(), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: '보내기' }));
};

beforeEach(() => {
  setAccessToken('token');
  session.status = 'authenticated';
  session.user = { publicId: 'usr_1', role: 'CUSTOMER' };
  uploads.items = [];
  router.push.mockReset();
  job = RUNNING;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe('QuoteStart 말로 만들기 (4차 QA 4번: 견적은 제작 조건 고르기에서 만든다)', () => {
  it('새로고침하면 이 탭에 적어 둔 작업을 되살려 첫 화면에서 이어 만든다. 진행 카드와 그만 만들기는 AI 대화에 둔다', async () => {
    rememberJob();
    renderScreen();

    const chip = await within(
      await screen.findByRole('list', { name: '올린 파일' }),
    ).findByRole('button', { name: /아기 고양이 피규어 만드는 중/ });
    expect(chip.getAttribute('aria-current')).toBe('true');
    expect(chip.getAttribute('aria-label')).toContain('만드는 중');
    expect(
      screen.getByRole('heading', { level: 1, name: '무엇을 만들까요?' }),
    ).toBeTruthy();
    expect(within(log()).getByText(TEXT)).toBeTruthy();
    // 확인 카드는 접수하면 진행 카드로 바뀌지만, 무엇을 만들기로 했는지(AI 문장)는 그 위에 남는다 (4차 QA 18번)
    expect(
      within(log()).getByText(/앉아 있는 아기 고양이 피규어를 새로 만들고/),
    ).toBeTruthy();
    expect(
      within(log()).getByRole('button', { name: '그만 만들기' }),
    ).toBeTruthy();
    expect(composer().disabled).toBe(true);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("다 만든 모양을 확정하면 견적 없이 칩으로 들고 있다가, '제작 조건 고르기'로 고른 파일을 올려 함께 견적을 만든다", async () => {
    rememberJob();
    job = succeededJob();
    uploads.items = [SELECTED];
    const server = renderScreen({
      'POST /api/v1/model-jobs/mjb_1/accept': () =>
        json(200, { fileId: 'fil_9' }),
      'POST /api/v1/quotes': () => json(201, { quoteNo: 'Q-261115-0001' }),
    });

    const proceed = await within(
      await screen.findByRole('log', { name: 'AI 대화' }),
    ).findByRole('button', { name: /이 모양으로 진행/ });
    expect(genChip()?.getAttribute('aria-label')).toContain('확정 필요');
    expect(readGenRecord('new')?.versions).toHaveLength(1);

    // 확정 전에는 넘어가지 않는다
    fireEvent.click(screen.getByRole('button', { name: '제작 조건 고르기' }));
    expect(screen.getAllByRole('status')).toContain(
      screen.getByText('말로 만든 모델을 확정해주세요'),
    );

    fireEvent.click(proceed);
    // 확정한 모델은 칩으로 남고 고른다. 견적에는 아직 넣지 않는다
    const made = await within(chips()).findByRole('button', {
      name: '아기 고양이 피규어.stl 올림',
    });
    expect(made.getAttribute('aria-current')).toBe('true');
    expect(genChip()).toBeNull();
    expect(server.calls.some((c) => c.path.startsWith('/api/v1/quotes'))).toBe(
      false,
    );
    expect(readGenRecord('new')).toBeNull();
    expect(readMadeModel('new')).toEqual({
      fileId: 'fil_9',
      jobId: 'mjb_1',
      name: '아기 고양이 피규어',
    });
    // 1개 제한: 확정한 모델이 있으면 대화 칸을 덮는다
    expect(
      screen.getByText('자연어로 만든 모델은 견적당 1개씩 가능해요'),
    ).toBeTruthy();
    expect(
      screen.getByText(
        '자연어로 모델을 다시 만들려면 확정한 모델을 삭제해주세요',
      ),
    ).toBeTruthy();
    expect(composer().disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '제작 조건 고르기' }));
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith('/quotes/Q-261115-0001/edit'),
    );
    expect(server.calls.find((c) => c.path === '/api/v1/quotes')?.body).toEqual(
      { items: [{ fileId: 'fil_1' }, { fileId: 'fil_9' }] },
    );
    // 확정한 모델을 새 견적에 옮겨 적고 첫 화면 기록은 지운다
    expect(readMadeFile('Q-261115-0001')).toBe('fil_9');
    expect(readMadeModel('Q-261115-0001')?.jobId).toBe('mjb_1');
    expect(readMadeModel('new')).toBeNull();
  });

  it('새로고침해도 확정한 모델 칩을 되살리고, 빼면 다시 만들 수 있다', async () => {
    job = succeededJob();
    markStartReload();
    writeMadeModel('new', {
      fileId: 'fil_9',
      jobId: 'mjb_1',
      name: '아기 고양이 피규어',
    });
    renderScreen();

    expect(
      await within(chips()).findByRole('button', {
        name: '아기 고양이 피규어.stl 올림',
      }),
    ).toBeTruthy();
    expect(composer().disabled).toBe(true);

    fireEvent.click(
      screen.getByRole('button', { name: '아기 고양이 피규어.stl 빼기' }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: '대화로 만든 모양을 뺄까요?',
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '빼기' }));
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: '올린 파일' })).toBeNull(),
    );
    expect(readMadeModel('new')).toBeNull();
    expect(composer().disabled).toBe(false);
  });

  it('다 만든 모양을 말로 고치면 그 모양을 바탕으로 보낸다', async () => {
    rememberJob();
    job = succeededJob();
    const server = renderScreen({
      'POST /api/v1/model-jobs/interpret': () =>
        json(200, genInterpretation({ kind: 'SHAPE_EDIT' })),
    });
    await screen.findByRole('button', { name: /이 모양으로 진행/ });
    expect(composer().placeholder).toBe(
      '모양을 대화로 고쳐 보세요. 예: 귀를 조금 더 크게',
    );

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

  it("만드는 동안 다른 파일을 봐도 되고, 그동안 다 만들면 칩에 점 · '다 만들었어요' 알림, '보기'로 그 모델로 간다", async () => {
    rememberJob();
    uploads.items = [DONE];
    const server = renderScreen();

    await within(
      await screen.findByRole('list', { name: '올린 파일' }),
    ).findByRole('button', { name: /아기 고양이 피규어 만드는 중/ });
    fireEvent.click(
      within(chips()).getByRole('button', { name: 'bracket.stl 올림' }),
    );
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
  });

  it('다 만든 모양이 있는 말로 만드는 칩은 묻고 뺀다', async () => {
    rememberJob();
    job = succeededJob();
    renderScreen();
    await screen.findByRole('button', { name: /이 모양으로 진행/ });

    fireEvent.click(
      screen.getByRole('button', { name: '아기 고양이 피규어 빼기' }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: '대화로 만든 모양을 뺄까요?',
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '빼기' }));
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: '올린 파일' })).toBeNull(),
    );
    expect(readGenRecord('new')).toBeNull();
  });

  it('다른 화면에 갔다가 돌아오면(새로고침 표시 없음) 적어 둔 것을 지우고 처음부터 시작한다', async () => {
    writeGenRecord('new', {
      versions: [],
      job: { jobId: 'mjb_1', text: TEXT, interpretation: genInterpretation() },
      selected: 0,
    });
    writeMadeModel('new', {
      fileId: 'fil_9',
      jobId: 'mjb_1',
      name: '아기 고양이 피규어',
    });
    renderScreen();
    expect(
      screen.getByRole('heading', { level: 1, name: '무엇을 만들까요?' }),
    ).toBeTruthy();
    expect(screen.queryByRole('list', { name: '올린 파일' })).toBeNull();
    await waitFor(() => expect(readGenRecord('new')).toBeNull());
    expect(readMadeModel('new')).toBeNull();
  });

  it('확정을 기다리는 말로 만들기가 있는데 파일 칩을 고르면 대화 칸을 덮고, 그 칩으로 돌아가면 연다 (1개 제한, 4차 QA 2번)', async () => {
    rememberJob();
    job = succeededJob();
    uploads.items = [DONE];
    renderScreen();
    await screen.findByRole('button', { name: /이 모양으로 진행/ });

    fireEvent.click(
      within(chips()).getByRole('button', { name: 'bracket.stl 올림' }),
    );
    expect(composer().disabled).toBe(true);
    // 입력창만 잠그지 않고 대화 칸 전체를 덮어 막힌 것을 알린다 (4차 QA 2번)
    expect(
      screen.getByText('다른 파일을 보는 동안은 대화할 수 없어요'),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: '아기 고양이 피규어 보기' }),
    );
    expect(composer().disabled).toBe(false);
    expect(
      screen.queryByText('다른 파일을 보는 동안은 대화할 수 없어요'),
    ).toBeNull();
  });

  it('확정 전 말로 만드는 칩 이름을 바꾸면 그 이름으로 보이고, 확정할 때 그 이름으로 등록한다 (4차 QA 8번)', async () => {
    rememberJob();
    job = succeededJob();
    const server = renderScreen({
      'POST /api/v1/model-jobs/mjb_1/accept': () =>
        json(200, { fileId: 'fil_9' }),
    });
    await screen.findByRole('button', { name: /이 모양으로 진행/ });

    fireEvent.click(
      screen.getByRole('button', { name: '아기 고양이 피규어 이름 바꾸기' }),
    );
    const dialog = await screen.findByRole('dialog', { name: '이름 바꾸기' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '새 이름' }), {
      target: { value: '우리 집 고양이' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '바꾸기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() =>
      expect(genChip()?.getAttribute('aria-label')).toContain('우리 집 고양이'),
    );

    fireEvent.click(screen.getByRole('button', { name: /이 모양으로 진행/ }));
    expect(
      await within(chips()).findByRole('button', {
        name: '우리 집 고양이.stl 올림',
      }),
    ).toBeTruthy();
    expect(
      server.calls.find((c) => c.path === '/api/v1/model-jobs/mjb_1/accept')
        ?.body,
    ).toEqual({ fileName: '우리 집 고양이' });
  });
});
