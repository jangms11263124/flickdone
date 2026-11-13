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
import { ApiError, setAccessToken } from '@/lib/api';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { PHONE_QUERY } from '@/shared/hooks/use-media-query';
import {
  previewFile,
  previewDownload,
} from '@/features/model-viewer/utils/test-preview';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
  type BackendCall,
} from '@/lib/api/test-backend';
import type { FileAnalysis } from '@/features/files/api/files-api';
import type {
  DraftQuote,
  InterpretResult,
  ItemOptionsPatch,
} from '../api/quotes-api';
import { readFilledVersion } from '../utils/filled-version';
import { applyOptionsPatch } from '../utils/item-options';
import {
  FUTURE_DATE,
  draftQuote,
  draftWith,
  finishes,
  interpretResult,
  interpretation,
  materials,
} from '../utils/test-interpret';
import {
  setUploadUnit,
  useUploadUnitStore,
} from '@/features/files/stores/upload-unit-store';
import { QuoteEdit } from './quote-edit';

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
// 사양서 올리기(서명 URL · 저장소 PUT · 완료 알리기)는 따로 시험한다 (upload-model-file.test). 여기서는 결과만 정한다
const uploadSpec = vi.hoisted(() => vi.fn());
// 모델 파일 올리기도 결과만 정할 때가 있다(읽지 못한 파일 바꾸기). 정하지 않으면 원래 함수를 쓴다
const uploadModel = vi.hoisted(() => vi.fn());
vi.mock('@/features/files/utils/upload-model-file', async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import('@/features/files/utils/upload-model-file')
    >();
  return {
    ...original,
    uploadFile: uploadSpec,
    uploadModelFile: (
      ...args: Parameters<typeof original.uploadModelFile>
    ): ReturnType<typeof original.uploadModelFile> =>
      uploadModel.getMockImplementation()
        ? uploadModel(...args)
        : original.uploadModelFile(...args),
  };
});
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  useParams: () => ({ quoteNo: 'Q-1' }),
  usePathname: () => '/quotes/Q-1/edit',
}));
vi.mock('next/dynamic', () => ({
  default: () =>
    function Scene() {
      return <div data-testid="connected-scene" />;
    },
}));

const INTERPRET = 'POST /api/v1/quotes/Q-1/interpret';
const ESTIMATE = 'POST /api/v1/quotes/Q-1/estimate';
const PATCH_ITEM_1 = 'PATCH /api/v1/quotes/Q-1/items/1';
const REANALYZE = 'POST /api/v1/files/fil_1/reanalyze';

const ANALYSIS: FileAnalysis = {
  status: 'SUCCEEDED',
  attempts: 1,
  failureReason: null,
  measuredTarget: 'ORIGINAL',
  repairStatus: 'NOT_NEEDED',
  bboxMm: { x: 42, y: 30, z: 18 },
  volumeMm3: 8400,
  surfaceAreaMm2: null,
  overhangRatio: 0.1,
  isWatertight: true,
  isManifold: true,
  hasSelfIntersection: false,
  computable: true,
  notice: null,
  canRetry: false,
};
const RUNNING: FileAnalysis = { ...ANALYSIS, status: 'RUNNING' };

/** 재질마다 다른 품목 금액(부가세 전). 재질 금액은 이것으로 낸 견적 합계(부가세 포함)다 */
const LINE_TOTALS: Record<string, number> = {
  STD_GREY: 10_000,
  STD_WHITE: 12_000,
  TOUGH: 18_000,
  CLEAR: 15_000,
};

/** 두 파일 모두 재질 · 수량을 고른 견적. 잠금이 아니면 견적 받기를 누를 수 있다 */
function readyQuote(saved: Parameters<typeof draftWith>[0]): DraftQuote {
  const quote = draftWith(saved);
  quote.items[1].options = { ...quote.items[0].options };
  return quote;
}

/** 파일이 하나인 견적 */
function singleQuote(overrides: Partial<DraftQuote> = {}): DraftQuote {
  const quote = draftQuote();
  return { ...quote, items: [quote.items[0]], ...overrides };
}

type EstimateBody = {
  items?: {
    itemNo: number;
    materialCode: string;
    quantity: number;
    finishCodes: string[];
    layerHeightMm?: number | null;
  }[];
};

/** 미리보기 응답: 보낸 품목마다 재질 금액(LINE_TOTALS)으로 계산한다 */
function estimateReply(call: BackendCall) {
  const sent = (call.body as EstimateBody).items ?? [];
  const total = sent.reduce(
    (sum, item) => sum + (LINE_TOTALS[item.materialCode] ?? 0),
    0,
  );
  return json(200, {
    currency: 'KRW',
    items: sent.map((item) => ({
      itemNo: item.itemNo,
      file: { fileId: `fil_${item.itemNo}`, name: 'bracket.stl' },
      analysis: { status: 'SUCCEEDED' },
      calcStatus: 'COMPUTED',
      pricingSource: 'ENGINE',
      options: {
        materialCode: item.materialCode,
        quantity: item.quantity,
        finishCodes: item.finishCodes,
        layerHeightMm: item.layerHeightMm ?? 0.1,
        orientation: 'ORIGINAL',
      },
      price: {
        unitPrice: 1,
        quantityDiscountRate: 1,
        lineFixedCost: 0,
        lineTotal: LINE_TOTALS[item.materialCode],
      },
      leadTimeBusinessDays: 5,
      dfm: { verdict: 'PASS', checks: [] },
      // 이 품목만 견적 받을 때 합계 (부가세 포함)
      itemTotalWithVat: (LINE_TOTALS[item.materialCode] ?? 0) * 1.1,
    })),
    summary: {
      itemsTotal: total,
      total,
      vat: total / 10,
      totalWithVat: total + total / 10,
      minimumOrderMet: true,
      shortfallKrw: 0,
      leadTimeBusinessDays: 5,
      expectedDueDate: '2099-11-11',
      partial: false,
    },
    reviewRequired: false,
    reviewItemNos: [],
    reviewNotice: null,
  });
}

type ScreenOptions = {
  estimate?: (call: BackendCall) => Response | Promise<Response>;
  /** 분석 상태 응답. 함수면 부를 때마다 정한다(늦게 답하기 등) */
  analysis?: FileAnalysis | (() => Promise<Response>);
  interpret?: (call: BackendCall) => Response | Promise<Response>;
  /** 1번 품목 저장 응답 (저장 실패 등) */
  patchItem1?: (call: BackendCall) => Response | Promise<Response>;
  /** 1번 품목 저장은 서버가 바로 처리하되 응답은 이 약속이 풀린 뒤 돌려준다 (응답 순서 바꾸기) */
  holdItem1?: Promise<void>;
  /** 견적 수정(PATCH /quotes/Q-1) 응답 (사양서 붙이기 실패 등) */
  patchQuote?: (call: BackendCall) => Response | Promise<Response>;
  /** 품목 빼기 응답. 없으면 서버 견적에서 빼고 견적 전체를 돌려준다 */
  removeItem?: (
    itemNo: number,
    call: BackendCall,
  ) => Response | Promise<Response>;
  /** 1번 파일 다시 분석 응답 (POST /files/fil_1/reanalyze) */
  reanalyze?: (call: BackendCall) => Response | Promise<Response>;
};

/** 가짜 백엔드가 들고 있는 지금 견적 (새로고침을 흉내 낼 때 다시 그린다) */
let server: DraftQuote;
/** 올린 사양서 파일 ID → 이름 (가짜 백엔드가 specFile.name으로 돌려준다) */
const specNames = new Map<string, string>();

/** 02 화면이 부르는 것을 답하는 가짜 백엔드. 저장하면 견적 값과 판(baseVersion)을 바꿔 돌려준다 */
function renderScreen(quote: DraftQuote, options: ScreenOptions = {}) {
  server = quote;
  let version = 1;
  const saved = (next: DraftQuote) => {
    version += 1;
    server = { ...next, baseVersion: `v${version}` };
    return json(200, server);
  };
  const patchItem = (itemNo: number) => (call: BackendCall) =>
    saved(applyOptionsPatch(server, itemNo, call.body as ItemOptionsPatch));
  const removeItem = (itemNo: number) => (call: BackendCall) =>
    options.removeItem
      ? options.removeItem(itemNo, call)
      : saved({
          ...server,
          items: server.items.filter((item) => item.itemNo !== itemNo),
        });
  const analysis = () =>
    typeof options.analysis === 'function'
      ? options.analysis()
      : json(200, options.analysis ?? ANALYSIS);
  const calls = fakeBackend({
    'GET /api/v1/quotes/Q-1': () => json(200, server),
    'GET /api/v1/materials': () => json(200, { items: materials }),
    'GET /api/v1/finishes': () => json(200, { items: finishes }),
    'GET /api/v1/files/fil_1': () => json(200, previewFile),
    'GET /api/v1/files/fil_2': () =>
      json(200, { ...previewFile, fileId: 'fil_2' }),
    'GET /api/v1/files/fil_1/analysis': analysis,
    'GET /api/v1/files/fil_2/analysis': analysis,
    [PATCH_ITEM_1]:
      options.patchItem1 ??
      (async (call) => {
        const response = patchItem(1)(call);
        await options.holdItem1;
        return response;
      }),
    'PATCH /api/v1/quotes/Q-1/items/2': patchItem(2),
    'DELETE /api/v1/quotes/Q-1/items/1': removeItem(1),
    // 올린 파일을 품목으로 넣는다(응답은 품목 번호뿐, 화면은 견적을 다시 읽는다)
    'POST /api/v1/quotes/Q-1/items': (call) => {
      const { fileId } = call.body as { fileId: string };
      const itemNo = Math.max(0, ...server.items.map((i) => i.itemNo)) + 1;
      saved({
        ...server,
        items: [
          ...server.items,
          {
            ...server.items[0]!,
            itemNo,
            file: { fileId, name: `${fileId}.stl` },
          },
        ],
      });
      return json(201, { itemNo });
    },
    'GET /api/v1/files/fil_9/analysis': () => json(200, ANALYSIS),
    'DELETE /api/v1/quotes/Q-1/items/2': removeItem(2),
    'PATCH /api/v1/quotes/Q-1':
      options.patchQuote ??
      ((call) => {
        // 사양서는 파일 ID(specFileId)로 붙이고 응답의 specFile로 돌려준다 (docs/api.md 5장 접수용 형식)
        const { specFileId, ...rest } = call.body as Record<string, unknown>;
        const next = { ...server, ...(rest as Partial<DraftQuote>) };
        if (typeof specFileId === 'string') {
          next.specFile = {
            fileId: specFileId,
            name: specNames.get(specFileId) ?? specFileId,
            interpreted: false,
          };
        } else if (specFileId === null) {
          next.specFile = null;
        }
        return saved(next);
      }),
    [ESTIMATE]: options.estimate ?? estimateReply,
    [INTERPRET]: options.interpret ?? (() => json(200, interpretResult())),
    ...(options.reanalyze && { [REANALYZE]: options.reanalyze }),
  });
  render(<QuoteEdit />);
  return calls;
}

const reply = (result: Partial<InterpretResult>) => () =>
  json(200, interpretResult(result));
const chatPanel = () => screen.getByRole('tabpanel', { name: /AI 대화/ });
/** 견적을 불러온 뒤 AI 대화 탭 */
const findChat = async () =>
  within(await screen.findByRole('tabpanel', { name: /AI 대화/ }));
const showConditions = () =>
  fireEvent.click(screen.getByRole('tab', { name: /제작 조건/ }));
/** 글은 AI 대화 탭의 입력창에서 보낸다. 제작 조건 탭에는 입력창이 없다 (S15P31D110-345) */
const send = (text: string) => {
  if (!screen.queryByLabelText('AI에게 보낼 글'))
    fireEvent.click(screen.getByRole('tab', { name: /AI 대화/ }));
  fireEvent.change(screen.getByLabelText('AI에게 보낼 글'), {
    target: { value: text },
  });
  fireEvent.click(screen.getByRole('button', { name: '보내기' }));
};
const callsTo = (calls: BackendCall[], key: string) =>
  calls.filter((c) => `${c.method} ${c.path.split('?')[0]}` === key);

// 잠긴 fieldset 안의 칸도 잠긴 것으로 친다 (input.disabled는 제 속성만 본다)
const isDisabled = (element: HTMLElement) => element.matches(':disabled');
/** 미리보기 머리 줄 '파일 추가' (누르면 모델 준비로 돌아간다, QA 72번) */
const addFileButton = () => screen.getByRole('button', { name: '파일 추가' });

beforeEach(() => {
  setAccessToken('token');
  useSessionStore.setState({
    status: 'authenticated',
    user: {
      publicId: 'usr_1',
      email: 'test@example.test',
      name: null,
      phone: null,
      role: 'CUSTOMER',
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  sessionStorage.clear();
});

it('다시 견적에서 참고 조건은 읽기 전용으로 보이고 금액은 현재 옵션으로 조회한다', async () => {
  const quote = singleQuote();
  quote.items[0].draftOptions = {
    materialCode: 'RETIRED_RESIN',
    quantity: 2,
    finishCodes: ['RETIRED_FINISH'],
    layerHeightMm: 0.05,
  };
  const calls = renderScreen(quote);
  await screen.findByText('참고 조건');
  expect(
    screen.getByText(/RETIRED_RESIN.*2개.*고정밀 출력.*RETIRED_FINISH/),
  ).toBeTruthy();
  expect(screen.getByRole('radio', { name: '스탠다드 그레이' })).toHaveProperty(
    'checked',
    true,
  );
  await waitFor(() =>
    expect(callsTo(calls, ESTIMATE).at(-1)?.body).toMatchObject({
      items: [
        {
          materialCode: 'STD_GREY',
          quantity: 2,
          finishCodes: ['PAINTING'],
          layerHeightMm: 0.05,
        },
      ],
    }),
  );
  expect(countCalls(calls, PATCH_ITEM_1)).toBe(0);
});

it.each([
  ['2099-11-12', false, false],
  ['2099-11-10', false, true],
  ['2099-11-10', true, false],
])(
  '희망 수령일 %s·부분 합계 %s일 때 빠른 수령일 사유 표시가 %s다',
  async (requestedDueDate, partial, shown) => {
    renderScreen(
      {
        ...readyQuote(null),
        requestedDueDate,
      },
      {
        estimate: async (call) => {
          const response = await estimateReply(call).json();
          return json(200, {
            ...response,
            summary: { ...response.summary, partial },
            reviewRequired: true,
          });
        },
      },
    );
    await screen.findByText('이대로 받으면 운영자 확인이 필요해요');
    await waitFor(() =>
      expect(!!screen.queryByText('빠른 희망 수령일')).toBe(shown),
    );
  },
);

describe('QuoteEdit 새로고침 뒤 AI 해석', () => {
  it('해석이 진행 중이면 해석할 때처럼 조건 · 파일 추가 · 견적 받기를 잠그고 interpret를 부르지 않는다', async () => {
    const calls = renderScreen(
      readyQuote(
        interpretation({ round: 1, inProgress: true, baseVersion: null }),
      ),
    );

    await within(await screen.findByRole('log')).findByText(
      'AI가 요청 글을 읽고 있어요.',
      { exact: false },
    );
    showConditions();
    const material = await screen.findByRole('radio', {
      name: '스탠다드 그레이',
    });
    expect(isDisabled(material)).toBe(true);
    expect(isDisabled(addFileButton())).toBe(true);
    expect(isDisabled(screen.getByRole('button', { name: /견적 받기/ }))).toBe(
      true,
    );
    expect(countCalls(calls, INTERPRET)).toBe(0);
  });

  it('끝난 회차를 되살리면 잠그지 않고 질문을 보이며, 화면을 열 때 interpret를 부르지 않는다', async () => {
    const calls = renderScreen(
      readyQuote(interpretation({ questions: ['도색 색상을 알려 주세요.'] })),
    );

    await screen.findByText('도색 색상을 알려 주세요.');
    showConditions();
    const material = await screen.findByRole('radio', {
      name: '스탠다드 그레이',
    });
    expect(isDisabled(material)).toBe(false);
    expect(isDisabled(addFileButton())).toBe(false);
    // 두 파일이 준비됐으니 분석 상태를 받으면 견적 받기를 누를 수 있다 (잠금 단언이 다른 까닭으로 통과하지 않게)
    await waitFor(() =>
      expect(
        isDisabled(screen.getByRole('button', { name: /견적 받기/ })),
      ).toBe(false),
    );
    expect(
      screen.queryByText('AI가 요청 글을 읽고 있어요.', { exact: false }),
    ).toBeNull();
    expect(countCalls(calls, INTERPRET)).toBe(0);
  });

  it('첫 화면 글이 있어도 해석한 회차가 있으면 다시 보내지 않고, 원문 · 지금 조건 · 마지막 질문을 보인다', async () => {
    const calls = renderScreen(
      singleQuote({
        requestText: '흰색으로 2개',
        interpretation: interpretation({
          questions: ['도색 색상을 알려 주세요.'],
        }),
      }),
    );

    const log = await findChat();
    await log.findByText('도색 색상을 알려 주세요.');
    expect(log.getByText('흰색으로 2개')).toBeTruthy();
    expect(log.getByText('지금 조건이에요')).toBeTruthy();
    // 재질 목록을 받으면 이름으로 보인다
    await log.findByText('스탠다드 그레이 · 2개 · 도색');
    expect(countCalls(calls, INTERPRET)).toBe(0);
  });

  it('회차 한도에 닿은 회차를 되살리면 제작 조건 탭에서 고르라고 하고 입력창을 막는다', async () => {
    renderScreen(
      singleQuote({
        interpretation: interpretation({ round: 2, roundLimitReached: true }),
      }),
    );

    const log = await findChat();
    await log.findByText('AI 제안은 여기까지예요.');
    expect(
      log.getByText('남은 칸은 ‘제작 조건’ 탭에서 골라주세요.'),
    ).toBeTruthy();
    expect(isDisabled(screen.getByLabelText('AI에게 보낼 글'))).toBe(true);
  });
});

describe('QuoteEdit 저장 실패 · 단위', () => {
  afterEach(() => setUploadUnit('MM'));

  it('AI가 채운 값을 저장하지 못하면 AI 대화 탭을 보는 중에도 오류를 보인다', async () => {
    renderScreen(singleQuote({ requestText: '10개' }), {
      interpret: reply({
        items: [{ itemNo: 1, fields: { quantity: 10 }, evidence: {} }],
      }),
      patchItem1: () => apiError(500, 'INTERNAL_ERROR'),
    });

    // 미리보기 오류와 별도로 저장 오류가 탭 밖에 보여야 한다.
    const message = await screen.findByText(/처리하지 못했어요/);
    const alert = message.closest('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.closest('[role="tabpanel"]')).toBeNull();
    expect(
      screen
        .getByRole('tab', { name: /AI 대화/ })
        .getAttribute('aria-selected'),
    ).toBe('true');
  });

  it('표시 단위를 바꾸면 크기 · 부피 · 표면적만 바꿔 보이고 파일은 다시 올리지 않는다 (QA 71번)', async () => {
    setUploadUnit('MM');
    const calls = renderScreen(singleQuote());
    const group = await screen.findByRole('radiogroup', { name: '표시 단위' });
    await screen.findByText('크기 (mm)');

    fireEvent.click(within(group).getByRole('radio', { name: 'inch' }));
    expect(screen.getByText('크기 (inch)')).toBeTruthy();
    expect(screen.getByText(/in³$/)).toBeTruthy();
    // 원본을 다시 올리거나 품목 파일을 바꾸지 않고, 올릴 때 쓸 단위도 그대로다
    expect(
      calls.some(
        (c) =>
          (c.method === 'POST' && c.path === '/api/v1/files') ||
          c.path.endsWith('/file'),
      ),
    ).toBe(false);
    expect(useUploadUnitStore.getState().unit).toBe('MM');
  });
});

describe('QuoteEdit 모델 준비로 돌아가기 (QA 72번)', () => {
  it("'파일 추가'를 누르면 같은 견적으로 모델 준비에 돌아가 넣은 파일을 칩으로 보이고 오른쪽은 대화로 만들기를 받으며, '제작 조건 고르기'로 돌아온다", async () => {
    const quote = singleQuote();
    renderScreen(quote);
    await screen.findByRole('radio', { name: '스탠다드 그레이' });

    fireEvent.click(addFileButton());
    expect(
      screen.getByRole('heading', { level: 1, name: '무엇을 만들까요?' }),
    ).toBeTruthy();
    expect(
      within(screen.getByRole('list', { name: '올린 파일' })).getByText(
        quote.items[0].file.name,
      ),
    ).toBeTruthy();
    // 오른쪽은 첫 화면처럼 AI 대화로 모델을 만든다(잠그지 않는다). 아래 바(견적 받기)는 두지 않는다
    expect(
      screen
        .getByRole('tab', { name: /AI 대화/ })
        .getAttribute('aria-selected'),
    ).toBe('true');
    expect(
      screen.getByRole('tab', { name: /AI 대화/ }).closest('[inert]'),
    ).toBeNull();
    const composer = screen.getByLabelText('AI에게 보낼 글');
    expect((composer as HTMLTextAreaElement).placeholder).toBe(
      '만들고 싶은 모양을 적어주세요',
    );
    expect(isDisabled(composer)).toBe(false);
    expect(screen.queryByRole('button', { name: /견적 받기/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '제작 조건 고르기' }));
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: '조건을 고르고 견적을 받아주세요',
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole('tab', { name: /AI 대화/ }).closest('[inert]'),
    ).toBeNull();
  });
});

describe('QuoteEdit 채운 판 기록', () => {
  it('여러 품목 · 수령일을 채운 저장의 응답 순서가 바뀌어도 서버의 지금 판을 적는다', async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls = renderScreen(
      { ...draftQuote(), requestText: '3개씩, 다음 주 금요일까지' },
      {
        interpret: reply({
          items: [
            { itemNo: 1, fields: { quantity: 3 }, evidence: {} },
            { itemNo: 2, fields: { quantity: 3 }, evidence: {} },
          ],
          common: { requestedDueDate: FUTURE_DATE, evidence: {} },
        }),
        // 서버는 1번 품목(v2) → 2번 품목(v3) → 수령일(v4) 순서로 처리했지만 1번 응답이 가장 늦게 온다
        holdItem1: hold,
      },
    );

    await waitFor(() => {
      expect(callsTo(calls, 'PATCH /api/v1/quotes/Q-1/items/2')).toHaveLength(
        1,
      );
      expect(callsTo(calls, 'PATCH /api/v1/quotes/Q-1')).toHaveLength(1);
    });
    release();

    await waitFor(() =>
      expect(readFilledVersion('Q-1')).toEqual({
        round: 1,
        baseVersion: 'v4',
      }),
    );
    expect(server.baseVersion).toBe('v4');
  });
});

describe('QuoteEdit 남은 회차 안내', () => {
  it('한 번 남으면 입력창 아래에 알리고, 다 쓰면 입력창을 막고 제작 조건 탭에서 고르라고 한다', async () => {
    let round = 0;
    const calls = renderScreen(singleQuote({ requestText: '흰색으로 5개' }), {
      // 서버처럼 해석한 회차를 견적 조회 응답에 남긴다 (한도 2회)
      interpret: () => {
        round += 1;
        server = {
          ...server,
          interpretation: interpretation({
            round,
            maxRounds: 2,
            baseVersion: server.baseVersion,
          }),
        };
        return json(200, interpretResult({ round }));
      },
    });

    await screen.findByText(
      '한 번 더 보낼 수 있어요. 남은 조건을 모두 적어주세요',
    );
    expect(isDisabled(screen.getByLabelText('AI에게 보낼 글'))).toBe(false);

    send('10개로 바꿔줘');
    await screen.findByText('조건은 ‘제작 조건’ 탭에서 골라주세요');
    expect(isDisabled(screen.getByLabelText('AI에게 보낼 글'))).toBe(true);
    expect(
      screen.queryByText(
        '한 번 더 보낼 수 있어요. 남은 조건을 모두 적어주세요',
      ),
    ).toBeNull();
    expect(callsTo(calls, INTERPRET)).toHaveLength(2);
    // 제작 조건 탭에는 입력창이 없다 (S15P31D110-345)
    showConditions();
    expect(screen.queryByLabelText('AI에게 보낼 글')).toBeNull();
  });
});

describe('QuoteEdit 첫 화면 글 자동 해석', () => {
  it('파일 분석이 끝나면 첫 화면 글로 한 번 해석하고, 받은 제안을 바로 채운다', async () => {
    const calls = renderScreen(singleQuote({ requestText: '흰색으로 5개' }), {
      interpret: reply({
        items: [
          {
            itemNo: 1,
            fields: { materialCode: 'STD_WHITE', quantity: 5 },
            evidence: {},
          },
        ],
      }),
    });

    const log = await findChat();
    await log.findByText('제작 조건을 채웠어요');
    expect(callsTo(calls, INTERPRET).map((c) => c.body)).toEqual([
      { text: '흰색으로 5개' },
    ]);
    await waitFor(() =>
      expect(callsTo(calls, PATCH_ITEM_1).map((c) => c.body)).toEqual([
        { materialCode: 'STD_WHITE', quantity: 5 },
      ]),
    );
    expect(log.getByText('스탠다드 화이트')).toBeTruthy();
    expect(log.getByText('5개')).toBeTruthy();

    // 제작 조건 탭: 원문을 그대로 보이고, AI가 채운 칸에 '추천'
    showConditions();
    const conditions = within(
      screen.getByRole('tabpanel', { name: /제작 조건/ }),
    );
    expect(conditions.getByText('AI가 내 글을 보고 채웠어요')).toBeTruthy();
    expect(conditions.getByText('흰색으로 5개')).toBeTruthy();
    expect(conditions.getAllByText('추천').length).toBeGreaterThanOrEqual(2);

    // 다시 그려져도 다시 보내지 않는다
    await waitFor(() => expect(countCalls(calls, INTERPRET)).toBe(1));
  });

  it('채운 뒤 새로고침해도 원문 · 지금 조건과 함께 마지막 질문을 되살린다 (채운 판을 적어 둠)', async () => {
    renderScreen(singleQuote({ requestText: '5개, 도색 색은?' }), {
      interpret: reply({
        items: [{ itemNo: 1, fields: { quantity: 5 }, evidence: {} }],
        questions: ['도색 색상을 알려 주세요.'],
      }),
    });
    await (await findChat()).findByText('제작 조건을 채웠어요');
    await waitFor(() => expect(sessionStorage.length).toBe(1));
    cleanup();

    // 서버는 해석 때의 판(v1)을 기록했고, 채운 저장으로 견적 판은 v2가 됐다
    renderScreen({
      ...server,
      interpretation: interpretation({
        baseVersion: 'v1',
        questions: ['도색 색상을 알려 주세요.'],
      }),
    });
    const log = await findChat();
    await log.findByText('도색 색상을 알려 주세요.');
    expect(log.getByText('5개, 도색 색은?')).toBeTruthy();
    expect(log.getByText('지금 조건이에요')).toBeTruthy();
  });

  it('분석을 기다리는 동안 고객이 고른 칸은 첫 화면 글의 제안으로 덮지 않는다', async () => {
    let finishAnalysis: () => void = () => undefined;
    const analyzed = new Promise<void>((resolve) => {
      finishAnalysis = resolve;
    });
    const calls = renderScreen(singleQuote({ requestText: '흰색으로 5개' }), {
      analysis: () => analyzed.then(() => json(200, ANALYSIS)),
      interpret: reply({
        items: [
          {
            itemNo: 1,
            fields: { materialCode: 'STD_WHITE', quantity: 5 },
            evidence: {},
          },
        ],
      }),
    });

    fireEvent.click(await screen.findByRole('tab', { name: /제작 조건/ }));
    fireEvent.click(await screen.findByRole('radio', { name: /^고강도/ }));
    await waitFor(() => expect(countCalls(calls, PATCH_ITEM_1)).toBe(1));
    expect(countCalls(calls, INTERPRET)).toBe(0);
    finishAnalysis();

    // 고객이 고른 제작 조건 탭에 그대로 있고, 채운 것은 원문 카드 · '추천'으로 알린다
    await screen.findByText('AI가 내 글을 보고 채웠어요');
    await waitFor(() =>
      expect(callsTo(calls, PATCH_ITEM_1).at(-1)?.body).toEqual({
        quantity: 5,
      }),
    );
    expect(server.items[0].options.materialCode).toBe('TOUGH');
  });

  it('첫 화면 글을 해석하지 못하면 그 글을 다시 보낼 수 있다', async () => {
    let attempt = 0;
    const calls = renderScreen(singleQuote({ requestText: '흰색으로 5개' }), {
      interpret: () => {
        attempt += 1;
        return attempt === 1
          ? apiError(503, 'AI_POLICY_NOT_CONFIGURED')
          : json(200, interpretResult());
      },
    });

    fireEvent.click(await screen.findByRole('button', { name: '다시 보내기' }));
    await (await findChat()).findByText('채울 조건을 찾지 못했어요');
    expect(callsTo(calls, INTERPRET).map((c) => c.body)).toEqual([
      { text: '흰색으로 5개' },
      { text: '흰색으로 5개' },
    ]);
  });

  it('파일을 분석하는 동안은 보내지 않고 기다린다고 알린다', async () => {
    const calls = renderScreen(singleQuote({ requestText: '흰색으로 5개' }), {
      analysis: RUNNING,
    });

    await (
      await findChat()
    ).findByText('파일 분석이 끝나면 이 글로 조건을 채워드려요');
    expect(countCalls(calls, INTERPRET)).toBe(0);
  });

  it('되돌리면 채우기 전 값으로 다시 저장하고, 다시 채울 수 있다', async () => {
    const calls = renderScreen(singleQuote({ requestText: '5개' }), {
      interpret: reply({
        items: [{ itemNo: 1, fields: { quantity: 5 }, evidence: {} }],
      }),
    });

    fireEvent.click(await screen.findByRole('button', { name: '되돌리기' }));
    await waitFor(() =>
      expect(callsTo(calls, PATCH_ITEM_1).map((c) => c.body)).toEqual([
        { quantity: 5 },
        { quantity: 2 },
      ]),
    );
    fireEvent.click(screen.getByRole('button', { name: '다시 채우기' }));
    await waitFor(() => expect(callsTo(calls, PATCH_ITEM_1)).toHaveLength(3));
    expect(countCalls(calls, INTERPRET)).toBe(1);
  });
});

describe('QuoteEdit 채팅으로 조건 채우기', () => {
  it('재질이 빠졌으면 재질마다 금액을 붙여 되묻고, 고르면 바로 저장한다', async () => {
    const quote = singleQuote();
    quote.items[0].options.materialCode = null;
    const calls = renderScreen(quote, {
      interpret: reply({
        missing: [{ itemNo: 1, field: 'materialCode' }],
        questions: ['1번 품목의 재질을 알려 주세요.'],
      }),
    });

    // 나눈 대화가 없으면 제작 조건 탭부터 보인다
    expect(
      (await screen.findByRole('tab', { name: /제작 조건/ })).getAttribute(
        'aria-selected',
      ),
    ).toBe('true');
    await screen.findByRole('radio', { name: '스탠다드 그레이' });
    send('튼튼하게 만들어줘');

    const white = await screen.findByRole('radio', {
      name: /^스탠다드 화이트/,
    });
    const log = within(chatPanel());
    // 재질마다 그 재질로 이 모델을 만들 때의 금액(부가세 포함, 보낸 품목 하나씩 미리보기)
    for (const price of ['11,000원', '13,200원', '19,800원', '16,500원']) {
      expect(await log.findByText(price)).toBeTruthy();
    }
    expect(
      log.getByText('재질마다 이 모델 예상 금액 · 부가세 포함'),
    ).toBeTruthy();
    // 재질 누락 질문을 서버 질문과 겹쳐 보이지 않는다
    expect(
      log.getByText('재질을 골라주세요', { selector: 'span' }),
    ).toBeTruthy();
    expect(log.queryByText('1번 품목의 재질을 알려 주세요.')).toBeNull();
    for (const material of materials) {
      expect(
        callsTo(calls, ESTIMATE).some(
          (c) =>
            (c.body as EstimateBody).items?.[0]?.materialCode === material.code,
        ),
      ).toBe(true);
    }
    // 제작 조건 탭에 답할 물음 수
    // 제작 조건 탭 이름 옆 노란 점 (화면 읽기 프로그램에는 글로)
    expect(
      screen.getByRole('tab', { name: /답할 물음이 있어요/ }),
    ).toBeTruthy();

    fireEvent.click(white);
    await waitFor(() =>
      expect(callsTo(calls, PATCH_ITEM_1).at(-1)?.body).toEqual({
        materialCode: 'STD_WHITE',
        finishCodes: ['PAINTING'],
        layerHeightMm: 0.05,
      }),
    );
    expect(countCalls(calls, INTERPRET)).toBe(1);
  });

  it('다음 글을 보내면 고른 답을 앞에 붙여 보내고, 지난 답은 글로만 남긴다', async () => {
    let round = 0;
    const calls = renderScreen(singleQuote(), {
      interpret: () => {
        round += 1;
        return json(
          200,
          round === 1
            ? interpretResult({
                missing: [{ itemNo: 1, field: 'materialCode' }],
              })
            : interpretResult({
                round: 2,
                items: [{ itemNo: 1, fields: { quantity: 3 }, evidence: {} }],
              }),
        );
      },
    });

    await screen.findByRole('radio', { name: '스탠다드 그레이' });
    send('튼튼하게');
    fireEvent.click(await screen.findByRole('radio', { name: /^고강도/ }));
    await waitFor(() =>
      expect(callsTo(calls, PATCH_ITEM_1).at(-1)?.body).toMatchObject({
        materialCode: 'TOUGH',
      }),
    );
    send('3개로 바꿔줘');

    await within(chatPanel()).findByText('제작 조건을 채웠어요');
    expect(callsTo(calls, INTERPRET).at(-1)?.body).toEqual({
      text: 'bracket.stl 재질: 고강도\n3개로 바꿔줘',
    });
    // 지난 답은 물음만 글로 남고 고를 수 없다
    const log = within(chatPanel());
    expect(log.getByText('답이 필요해요')).toBeTruthy();
    expect(log.queryByRole('radio')).toBeNull();
  });

  it('수량은 묻는 자리의 칸에 Enter로 넣고, 글로 답할 물음은 그 아래 안내 · 입력창 안 글로 알린다', async () => {
    const quote = singleQuote();
    quote.items[0].options.quantity = null;
    const calls = renderScreen(quote, {
      interpret: reply({
        missing: [{ itemNo: 1, field: 'quantity' }],
        questions: [
          '1번 품목의 수량을 알려 주세요.',
          '제작할 품목의 요청 내용을 입력해 주세요.',
        ],
      }),
    });

    await screen.findByRole('radio', { name: '스탠다드 그레이' });
    send('다음 주 금요일까지');

    const log = within(chatPanel());
    const quantity = await log.findByRole('spinbutton', { name: '수량' });
    // 글로만 답할 물음 바로 아래에 안내 하나, 입력창 안 글은 그 물음 (서버 문구의 마침표는 뺀다)
    const question = log.getByText('제작할 품목의 요청 내용을 입력해 주세요.');
    expect(question.closest('li')?.textContent).toContain(
      '입력창에 답을 적어주세요.',
    );
    expect(log.getAllByText('입력창에 답을 적어주세요.')).toHaveLength(1);
    expect(
      screen.getByLabelText('AI에게 보낼 글').getAttribute('placeholder'),
    ).toBe('제작할 품목의 요청 내용을 입력해 주세요');

    // 범위 밖이면 저장하지 않고 제작 조건 수량 칸과 같은 말로 알린다
    fireEvent.change(quantity, { target: { value: '0' } });
    fireEvent.keyDown(quantity, { key: 'Enter' });
    expect((await log.findByRole('alert')).textContent).toBe(
      '1 ~ 10,000개로 적어주세요',
    );
    // 빈 수량은 화면을 열 때 1개로 채워 둔 것 하나뿐이다
    expect(callsTo(calls, PATCH_ITEM_1).map((c) => c.body)).toEqual([
      { quantity: 1 },
    ]);

    fireEvent.change(quantity, { target: { value: '12' } });
    fireEvent.keyDown(quantity, { key: 'Enter' });
    await waitFor(() =>
      expect(callsTo(calls, PATCH_ITEM_1).map((c) => c.body)).toEqual([
        { quantity: 1 },
        { quantity: 12 },
      ]),
    );
    expect(log.queryByRole('alert')).toBeNull();
    expect(
      log.getByText('수량을 적어주세요', { selector: 'span' }).closest('p')
        ?.textContent,
    ).toContain('(답함)');
    // 제작 조건 탭 수량도 같은 값이다
    showConditions();
    expect(
      (screen.getByRole('spinbutton', { name: /^수량/ }) as HTMLInputElement)
        .value,
    ).toBe('12');
    // 넣은 수량은 다음 글에 답으로 붙는다
    fireEvent.click(screen.getByRole('tab', { name: /AI 대화/ }));
    send('주문 글이에요');
    await waitFor(() =>
      expect(callsTo(calls, INTERPRET).at(-1)?.body).toEqual({
        text: 'bracket.stl 수량: 12개\n주문 글이에요',
      }),
    );
    expect(countCalls(calls, INTERPRET)).toBe(2);
  });

  it('제작 조건 수량이 비어 있으면 1개로 채워 저장하고, +는 2로 올린다', async () => {
    const quote = singleQuote();
    quote.items[0].options.quantity = null;
    const calls = renderScreen(quote);
    await screen.findByRole('radio', { name: '스탠다드 그레이' });

    const quantity = screen.getByRole('spinbutton', {
      name: /^수량/,
    }) as HTMLInputElement;
    await waitFor(() => expect(quantity.value).toBe('1'));
    await waitFor(() =>
      expect(callsTo(calls, PATCH_ITEM_1).map((c) => c.body)).toEqual([
        { quantity: 1 },
      ]),
    );
    fireEvent.click(screen.getByRole('button', { name: '수량 늘리기' }));
    expect(quantity.value).toBe('2');
    await waitFor(() =>
      expect(callsTo(calls, PATCH_ITEM_1).map((c) => c.body)).toEqual([
        { quantity: 1 },
        { quantity: 2 },
      ]),
    );
  });

  it('적용 버튼으로도 넣고, 이미 같은 수량이면 다시 저장하지 않는다', async () => {
    const quote = singleQuote();
    quote.items[0].options.quantity = null;
    const calls = renderScreen(quote, {
      interpret: reply({ missing: [{ itemNo: 1, field: 'quantity' }] }),
    });

    await screen.findByRole('radio', { name: '스탠다드 그레이' });
    send('튼튼하게');
    const log = within(chatPanel());
    const quantity = await log.findByRole('spinbutton', { name: '수량' });
    // 글로 답할 물음이 없으면 안내 · 입력창 안 글을 바꾸지 않는다
    expect(log.queryByText('입력창에 답을 적어주세요.')).toBeNull();
    expect(
      screen.getByLabelText('AI에게 보낼 글').getAttribute('placeholder'),
    ).toBe('원하는 조건을 적어주세요');

    // 첫 저장은 빈 수량을 1개로 채운 것이다
    fireEvent.change(quantity, { target: { value: '3' } });
    fireEvent.click(log.getByRole('button', { name: '적용' }));
    await waitFor(() => expect(callsTo(calls, PATCH_ITEM_1)).toHaveLength(2));
    fireEvent.click(log.getByRole('button', { name: '적용' }));
    expect(callsTo(calls, PATCH_ITEM_1)).toHaveLength(2);
  });

  it('채울 조건을 찾지 못하면 적을 조건을 알리고, 준비 중이라고 하지 않는다', async () => {
    renderScreen(singleQuote());

    await screen.findByRole('radio', { name: '스탠다드 그레이' });
    send('고양이 모양으로 만들어줘');

    const log = within(chatPanel());
    await log.findByText('채울 조건을 찾지 못했어요');
    expect(
      log.getByText('재질 · 수량 · 후처리 · 희망 수령일을 적어주세요.'),
    ).toBeTruthy();
    expect(log.queryByText(/준비 중/)).toBeNull();
  });

  it('해석하지 못하면 알리고, 같은 글을 다시 보낼 수 있다', async () => {
    let attempt = 0;
    const calls = renderScreen(singleQuote(), {
      interpret: () => {
        attempt += 1;
        return attempt === 1
          ? apiError(503, 'AI_POLICY_NOT_CONFIGURED')
          : json(200, interpretResult());
      },
    });

    await screen.findByRole('radio', { name: '스탠다드 그레이' });
    send('5개');
    fireEvent.click(await screen.findByRole('button', { name: '다시 보내기' }));

    await within(chatPanel()).findByText('채울 조건을 찾지 못했어요');
    expect(callsTo(calls, INTERPRET).map((c) => c.body)).toEqual([
      { text: '5개' },
      { text: '5개' },
    ]);
  });
});

describe('QuoteEdit 아직 없는 것', () => {
  it('출력 방식은 고를 칸 없이 재질 제목 옆에 레진이라고 알리고, 준비 중 글 · 말로 만들기 입구는 두지 않는다', async () => {
    renderScreen(singleQuote());

    const material = await screen.findByRole('group', { name: '재질' });
    // 레진뿐이라 고르는 칸(라디오)을 두지 않는다 (S15P31D110-345)
    expect(within(material).getByText('레진 · 매끈하고 정밀해요')).toBeTruthy();
    expect(screen.queryByRole('radio', { name: '레진' })).toBeNull();
    expect(screen.queryByRole('radio', { name: '필라멘트' })).toBeNull();
    expect(screen.queryByRole('button', { name: /말로 만들기/ })).toBeNull();
    expect(screen.queryByText('준비 중', { selector: 'label *' })).toBeNull();
  });
});

describe('QuoteEdit 휴대폰', () => {
  /** 휴대폰 폭(48rem 미만)으로 본다 */
  const phone = () =>
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === PHONE_QUERY,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));

  it('재질을 금액이 붙은 세 줄로 두고, 다른 재질 보기로 펼치며, 고르면 바로 저장한다', async () => {
    phone();
    const calls = renderScreen(singleQuote());

    const material = await screen.findByRole('group', { name: '재질' });
    expect(within(material).getAllByRole('radio')).toHaveLength(3);
    // 조건을 멈추고 1초 뒤 재질마다 그 재질일 때 견적 합계를 부른다 (합계 미리보기와 따로)
    expect(
      // 고른 재질(스탠다드 그레이 11,000원)과의 차이 (S15P31D110-345)
      await within(material).findByText('+8,800원', undefined, {
        timeout: 3000,
      }),
    ).toBeTruthy();
    expect(
      within(material).getByText(
        '고른 재질은 이 모델 예상 금액, 다른 재질은 바뀌는 금액 · 부가세 포함',
      ),
    ).toBeTruthy();
    fireEvent.click(
      within(material).getByRole('button', { name: '다른 재질 보기' }),
    );
    expect(within(material).getAllByRole('radio')).toHaveLength(4);

    fireEvent.click(within(material).getByRole('radio', { name: /^투명/ }));
    await waitFor(() => expect(countCalls(calls, PATCH_ITEM_1)).toBe(1));
    expect(callsTo(calls, PATCH_ITEM_1)[0]!.body).toMatchObject({
      materialCode: 'CLEAR',
    });
  });

  it('제작 조건 탭 맨 위 원문은 접어 두고 원문 보기로 펼친다', async () => {
    phone();
    renderScreen(singleQuote({ requestText: '흰색으로 5개' }), {
      analysis: RUNNING,
    });
    await screen.findByRole('tab', { name: /제작 조건/ });
    showConditions();

    const open = screen.getByRole('button', { name: '원문 보기' });
    expect(open.getAttribute('aria-expanded')).toBe('false');
    const source = document.getElementById(
      open.getAttribute('aria-controls')!,
    )!;
    expect(source.className).toContain('max-md:hidden');
    fireEvent.click(open);
    expect(
      screen
        .getByRole('button', { name: '원문 접기' })
        .getAttribute('aria-expanded'),
    ).toBe('true');
    expect(source.className).not.toContain('max-md:hidden');
  });

  it('넓은 화면은 재질을 칩 세 개로 두고 이름 아래 금액을 붙이며, 금액은 설명으로 읽는다', async () => {
    renderScreen(singleQuote());
    const material = await screen.findByRole('group', { name: '재질' });

    // 휴대폰 줄과 같이 접어 둔 세 개만 금액을 부르고, 다른 재질 보기로 펼친다
    expect(within(material).getAllByRole('radio')).toHaveLength(3);
    expect(
      // 고른 재질(스탠다드 그레이 11,000원)과의 차이 (S15P31D110-345)
      await within(material).findByText('+8,800원', undefined, {
        timeout: 3000,
      }),
    ).toBeTruthy();
    expect(
      within(material).getByText(
        '고른 재질은 이 모델 예상 금액, 다른 재질은 바뀌는 금액 · 부가세 포함',
      ),
    ).toBeTruthy();
    // 고른 재질 금액은 아래 바 합계와 같다. 화면 금액은 모두 부가세 포함이고 '이 파일 예상 금액'은 두지 않는다 (S15P31D110-330)
    const footer = document.querySelector('footer')!;
    expect(within(material).getByText('11,000원')).toBeTruthy();
    expect(within(footer).getByText('11,000원')).toBeTruthy();
    expect(screen.queryByText(/부가세 별도/)).toBeNull();
    expect(screen.queryByText('이 파일 예상 금액')).toBeNull();
    // 이름은 재질 이름 그대로, 금액은 설명으로 읽는다
    const tough = within(material).getByRole('radio', {
      name: '고강도',
    });
    // 금액 · 기준을 설명으로 읽는다 (금액만으로는 무슨 금액인지 몰라서, S15P31D110-330)
    const described = tough
      .getAttribute('aria-describedby')!
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent);
    expect(described[0]).toMatch(/^[+−][\d,]+원$/);
    expect(described[1]).toBe(
      '고른 재질은 이 모델 예상 금액, 다른 재질은 바뀌는 금액 · 부가세 포함',
    );
    fireEvent.click(
      within(material).getByRole('button', { name: '다른 재질 보기' }),
    );
    expect(within(material).getAllByRole('radio')).toHaveLength(4);
  });
});

describe('QuoteEdit 재질 · 후처리 목록 실패', () => {
  it('빨간 상자 없이 문구 옆에 옅은 파랑 다시 불러오기를 둔다', async () => {
    fakeBackend({
      'GET /api/v1/quotes/Q-1': () => json(200, readyQuote(null)),
      'GET /api/v1/materials': () => apiError(503, 'SERVICE_UNAVAILABLE'),
      'GET /api/v1/finishes': () => json(200, { items: finishes }),
      'GET /api/v1/files/fil_1/analysis': () => json(200, ANALYSIS),
      'GET /api/v1/files/fil_2/analysis': () => json(200, ANALYSIS),
    });
    render(<QuoteEdit />);

    const retry = await screen.findByRole('button', { name: '다시 불러오기' });
    // 다시 할 수 있는 오류는 빨간 상자 안에 버튼을 두지 않는다 (docs/ui-rules.md 2.3)
    expect(retry.dataset.variant).toBe('soft');
    expect(retry.closest('[role="alert"]')?.className).not.toContain(
      'bg-danger-bg',
    );
  });
});

const PATCH_QUOTE = 'PATCH /api/v1/quotes/Q-1';
const specInput = () =>
  document.querySelector<HTMLInputElement>(
    'input[type="file"][accept=".pdf,.png,.jpg,.jpeg"]',
  )!;
const pickSpec = (name: string) =>
  fireEvent.change(specInput(), {
    target: { files: [new File(['spec'], name)] },
  });

describe('QuoteEdit 사양서 첨부', () => {
  beforeEach(() => {
    uploadSpec.mockImplementation((file: File) => {
      specNames.set('fil_spec', file.name);
      return Promise.resolve({ fileId: 'fil_spec' });
    });
  });
  afterEach(() => {
    specNames.clear();
    uploadSpec.mockReset();
  });

  it('PDF를 올려 견적에 붙이면 이름 · 빼기를 보이고, AI 대화 탭에서 읽히는 법을 알린다', async () => {
    const calls = renderScreen(singleQuote());

    await screen.findByRole('button', { name: '도면 · 사양서 첨부' });
    pickSpec('bracket_spec.pdf');

    await screen.findByRole('button', {
      name: '사양서 bracket_spec.pdf 빼기',
    });
    expect(uploadSpec.mock.calls[0][1]).toEqual({
      kind: 'SPEC_DOC',
      unit: 'MM',
    });
    expect(callsTo(calls, PATCH_QUOTE).map((c) => c.body)).toEqual([
      { specFileId: 'fil_spec' },
    ]);
    // 붙이면 AI 대화 탭으로 넘어가 글을 보내면 함께 읽는다고 알리고, 예시 칩 맨 앞에 사양서 글을 둔다
    const log = within(chatPanel());
    expect(log.getByText('사양서를 붙였어요')).toBeTruthy();
    expect(
      log.getByText('보내지 않고 견적을 받으면 운영자가 사양서를 확인해요.'),
    ).toBeTruthy();
    expect(
      screen.getAllByRole('button', { name: /사양서대로 채워줘/ }),
    ).toHaveLength(1);
    // 이름은 붙이기 응답의 specFile로 보이고, 탭 저장소에는 적지 않는다
    expect(server.specFile).toEqual({
      fileId: 'fil_spec',
      name: 'bracket_spec.pdf',
      interpreted: false,
    });
    expect(sessionStorage.length).toBe(0);
  });

  it('PDF · PNG · JPG가 아니면 올리지 않고 알린다', async () => {
    renderScreen(singleQuote());

    await screen.findByRole('button', { name: '도면 · 사양서 첨부' });
    pickSpec('notes.docx');

    expect(
      await screen.findByText('PDF · PNG · JPG 파일만 붙일 수 있어요.'),
    ).toBeTruthy();
    expect(uploadSpec).not.toHaveBeenCalled();
  });

  it('올리기 · 붙이기가 실패하면 고객 문구로 알리고 다시 고를 수 있다 (다른 견적에 쓴 사양서)', async () => {
    renderScreen(singleQuote(), {
      patchQuote: () => apiError(400, 'VALIDATION_FAILED'),
    });

    await screen.findByRole('button', { name: '도면 · 사양서 첨부' });
    pickSpec('b.pdf');

    expect(
      await screen.findByText(
        '다른 견적에 붙인 사양서예요. 파일을 다시 골라주세요.',
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '도면 · 사양서 첨부' }),
    ).toBeTruthy();
  });

  it('빼면 specFileId를 null로 보내고 붙이기 전으로 돌아간다', async () => {
    const calls = renderScreen(singleQuote());

    await screen.findByRole('button', { name: '도면 · 사양서 첨부' });
    pickSpec('spec.png');
    fireEvent.click(
      await screen.findByRole('button', { name: '사양서 spec.png 빼기' }),
    );

    await screen.findByRole('button', { name: '도면 · 사양서 첨부' });
    expect(callsTo(calls, PATCH_QUOTE).map((c) => c.body)).toEqual([
      { specFileId: 'fil_spec' },
      { specFileId: null },
    ]);
    expect(within(chatPanel()).queryByText('사양서를 붙였어요')).toBeNull();
    expect(server.specFile).toBeNull();
  });

  it('보내면 사양서에서 찾은 근거만 쪽 번호와 함께 모아 보이고, 읽히는 법 안내는 거둔다', async () => {
    renderScreen(singleQuote(), {
      interpret: reply({
        items: [
          {
            itemNo: 1,
            fields: { materialCode: 'STD_WHITE', quantity: 20 },
            evidence: {
              materialCode: { quote: '재질: 백색 레진', page: 1 },
              // 고객 글에서 찾은 근거(쪽 번호 없음)는 보이지 않는다
              quantity: { quote: '20개' },
            },
          },
        ],
      }),
    });

    await screen.findByRole('button', { name: '도면 · 사양서 첨부' });
    pickSpec('spec.pdf');
    await screen.findByRole('button', { name: '사양서 spec.pdf 빼기' });
    send('사양서대로 20개');

    const log = within(chatPanel());
    await log.findByText('사양서에서 찾았어요');
    expect(log.getByText('재질 · 1쪽')).toBeTruthy();
    expect(log.getByText('“재질: 백색 레진”')).toBeTruthy();
    expect(log.queryByText('“20개”')).toBeNull();
    expect(log.queryByText('사양서를 붙였어요')).toBeNull();
    expect(
      screen.queryByRole('button', { name: /사양서대로 채워줘/ }),
    ).toBeNull();
  });

  it('사양서를 읽지 못하면 운영자가 확인한다고 알리고, 읽은 것으로 치지 않아 다시 보낼 수 있다', async () => {
    renderScreen(singleQuote(), {
      interpret: reply({ specUnreviewed: true, needsReview: true }),
    });

    await screen.findByRole('button', { name: '도면 · 사양서 첨부' });
    pickSpec('spec.jpg');
    await screen.findByRole('button', { name: '사양서 spec.jpg 빼기' });
    send('사양서대로 채워줘');

    const log = within(chatPanel());
    await log.findByText('사양서를 읽지 못했어요.');
    expect(
      log.getByText('견적을 받으면 운영자가 사양서를 확인해요.'),
    ).toBeTruthy();
    // 서버도 이 회차를 사양서 해석으로 치지 않는다 (specFile.interpreted false)
    expect(log.getByText('사양서를 붙였어요')).toBeTruthy();
  });

  it('올리기 단계의 400은 다른 견적에 쓴 사양서가 아니라 파일 이름을 확인하라고 알린다', async () => {
    uploadSpec.mockRejectedValueOnce(
      new ApiError(400, 'VALIDATION_FAILED', 'x'),
    );
    renderScreen(singleQuote());

    await screen.findByRole('button', { name: '도면 · 사양서 첨부' });
    pickSpec('a.pdf');

    expect(
      await screen.findByText('파일 이름을 확인하고 다시 골라주세요.'),
    ).toBeTruthy();
    expect(screen.queryByText(/다른 견적에 붙인 사양서/)).toBeNull();
  });

  it('AI 호출이 실패한 응답이면 사양서를 읽지 않은 것으로 두어 안내 · 예시 칩이 남고 다시 보낼 수 있다', async () => {
    let attempt = 0;
    const calls = renderScreen(singleQuote(), {
      interpret: () => {
        attempt += 1;
        return json(
          200,
          interpretResult(
            attempt === 1
              ? { manualInputRequired: true, needsReview: true }
              : {},
          ),
        );
      },
    });

    await screen.findByRole('button', { name: '도면 · 사양서 첨부' });
    pickSpec('spec.pdf');
    await screen.findByRole('button', { name: '사양서 spec.pdf 빼기' });
    send('사양서대로 채워줘');

    const log = within(chatPanel());
    await log.findByText('AI가 요청을 해석하지 못했어요.');
    expect(log.getByText('사양서를 붙였어요')).toBeTruthy();

    send('사양서대로 채워줘');
    await waitFor(() => expect(attempt).toBe(2));
    await waitFor(() =>
      expect(log.queryByText('사양서를 붙였어요')).toBeNull(),
    );
    expect(callsTo(calls, INTERPRET)).toHaveLength(2);
  });

  it('사양서를 붙이면 서버의 검토 판정이 바뀌므로 미리보기를 다시 부른다', async () => {
    const calls = renderScreen(readyQuote(null));

    await screen.findByRole('button', { name: '도면 · 사양서 첨부' });
    const before = countCalls(calls, ESTIMATE);
    pickSpec('spec.pdf');
    await screen.findByRole('button', { name: '사양서 spec.pdf 빼기' });

    // 사양서를 붙이면 검토 판정이 바뀌므로 미리보기를 다시 부른다
    await waitFor(() =>
      expect(countCalls(calls, ESTIMATE)).toBeGreaterThan(before),
    );
  });

  it('사양서가 없으면 AI 답이 와도 견적 값이 같으면 미리보기를 다시 부르지 않는다', async () => {
    const calls = renderScreen(singleQuote());

    await screen.findByRole('radio', { name: '스탠다드 그레이' });
    await waitFor(() => expect(countCalls(calls, ESTIMATE)).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 800));
    const before = countCalls(calls, ESTIMATE);
    send('고양이 모양으로 만들어줘');
    await within(chatPanel()).findByText('채울 조건을 찾지 못했어요');
    await new Promise((resolve) => setTimeout(resolve, 800));

    expect(countCalls(calls, ESTIMATE)).toBe(before);
  });

  it('견적 응답에 붙은 사양서가 있으면 새 탭에서도 이름 · 빼기를 보이고, AI가 읽었으면 다시 보내라고 하지 않는다', async () => {
    renderScreen(
      singleQuote({
        specFile: {
          fileId: 'fil_spec',
          name: 'old_spec.pdf',
          interpreted: true,
        },
      }),
    );

    expect(
      await screen.findByRole('button', { name: '사양서 old_spec.pdf 빼기' }),
    ).toBeTruthy();
    expect(screen.queryByText('사양서를 붙였어요')).toBeNull();
    expect(
      screen.queryByRole('button', { name: /사양서대로 채워줘/ }),
    ).toBeNull();
  });

  it('붙었지만 AI가 아직 읽지 않은 사양서는 새 탭에서도 보내라고 알리고, 빼면 서버에서도 뺀다', async () => {
    const calls = renderScreen(
      singleQuote({
        specFile: {
          fileId: 'fil_old',
          name: 'old_spec.pdf',
          interpreted: false,
        },
      }),
    );

    const removeButton = await screen.findByRole('button', {
      name: '사양서 old_spec.pdf 빼기',
    });
    // 나눈 대화가 없어 제작 조건 탭으로 열린다. AI 대화 탭에 보내라는 안내가 있다
    fireEvent.click(screen.getByRole('tab', { name: /AI 대화/ }));
    expect(within(chatPanel()).getByText('사양서를 붙였어요')).toBeTruthy();
    fireEvent.click(removeButton);

    await screen.findByRole('button', { name: '도면 · 사양서 첨부' });
    expect(callsTo(calls, PATCH_QUOTE).map((c) => c.body)).toEqual([
      { specFileId: null },
    ]);
    expect(within(chatPanel()).queryByText('사양서를 붙였어요')).toBeNull();
  });
});

describe('QuoteEdit 3D 뷰어 연결', () => {
  it('선택 파일만 미리 보고 기존 분석 조회로 계산 불가 bboxMm도 한 번만 표시한다', async () => {
    const calls = fakeBackend({
      'GET /api/v1/quotes/Q-1': () => json(200, readyQuote(null)),
      'GET /api/v1/materials': () => json(200, { items: materials }),
      'GET /api/v1/finishes': () => json(200, { items: finishes }),
      'GET /api/v1/files/fil_1/analysis': () =>
        json(200, { ...ANALYSIS, computable: false }),
      'GET /api/v1/files/fil_2/analysis': () =>
        json(200, { ...ANALYSIS, bboxMm: { x: 10, y: 20, z: 30 } }),
      'GET /api/v1/files/fil_1': () =>
        json(200, { ...previewFile, format: 'STL' }),
      'GET /api/v1/files/fil_1/download-url': () =>
        json(200, previewDownload('ORIGINAL')),
      'GET /api/v1/files/fil_2': () =>
        json(200, {
          ...previewFile,
          fileId: 'fil_2',
          format: 'STL',
          unit: 'MM',
        }),
      'GET /api/v1/files/fil_2/download-url': () =>
        json(200, previewDownload('ORIGINAL')),
      'GET /preview': () =>
        new Response(
          'solid sample\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 1\nendloop\nendfacet\nendsolid sample',
        ),
    });
    render(<QuoteEdit />);
    await screen.findByTestId('connected-scene');
    expect(screen.getAllByText('42.0 × 30.0 × 18.0')).toHaveLength(1);
    // 휴대폰은 뷰어 위(모서리), 넓은 화면은 안내 칸에 쓴다(CSS로 하나만 보인다)
    expect(screen.getAllByText('원본 파일 단위: inch').length).toBeGreaterThan(
      0,
    );
    expect(countCalls(calls, 'GET /api/v1/files/fil_1/analysis')).toBe(1);
    expect(countCalls(calls, 'GET /api/v1/files/fil_2/analysis')).toBe(1);
    // 원본을 먼저 요청했으면 분석 완료 응답을 받은 뒤 서버 미리보기 주소를 한 번 더 확인한다.
    const firstFileRequests = countCalls(
      calls,
      'GET /api/v1/files/fil_1/download-url',
    );
    expect(firstFileRequests).toBeGreaterThanOrEqual(1);
    expect(firstFileRequests).toBeLessThanOrEqual(2);
    expect(countCalls(calls, 'GET /api/v1/files/fil_2/download-url')).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: /lid\.stl/ }));
    await screen.findByTestId('connected-scene');
    expect(screen.getAllByText('10.0 × 20.0 × 30.0')).toHaveLength(1);
    expect(screen.getAllByText('원본 파일 단위: mm').length).toBeGreaterThan(0);
    expect(screen.queryByText('42.0 × 30.0 × 18.0')).toBeNull();
    expect(countCalls(calls, 'GET /api/v1/files/fil_2/download-url')).toBe(1);
  });
});

describe('QuoteEdit 읽지 못한 파일 바꾸기 (S15P31D110-345)', () => {
  afterEach(() => {
    uploadModel.mockReset();
    vi.restoreAllMocks();
  });

  it('조건 칸 대신 안내를 두고, 다른 파일로 바꾸면 새 파일을 넣은 뒤 옛 품목을 빼고 새 칩을 고른다', async () => {
    uploadModel.mockResolvedValue({ fileId: 'fil_9' });
    // 파일 고르기 창은 열지 않고, 누른 칸(this)을 기록에서 꺼낸다
    const click = vi
      .spyOn(HTMLInputElement.prototype, 'click')
      .mockImplementation(() => {});
    const calls = renderScreen(singleQuote(), {
      analysis: { ...ANALYSIS, status: 'FAILED', failureReason: 'PARSE_ERROR' },
    });

    const replace = await screen.findByRole('button', {
      name: '다른 파일로 바꾸기',
    });
    // 읽지 못한 파일은 견적을 받을 수 없어 조건 칸을 두지 않는다
    expect(
      screen.getByText('파일을 바꾸면 조건을 고를 수 있어요'),
    ).toBeTruthy();
    expect(screen.queryByRole('group', { name: '재질' })).toBeNull();

    fireEvent.click(replace);
    const picker = click.mock.contexts.at(-1) as HTMLInputElement;
    expect(picker).toBeInstanceOf(HTMLInputElement);
    // 바꾸기 칸은 하나만 고른다
    expect(picker.multiple).toBe(false);
    fireEvent.change(picker, {
      target: { files: [new File(['solid a'], 'fixed.stl')] },
    });

    await waitFor(() =>
      expect(countCalls(calls, 'DELETE /api/v1/quotes/Q-1/items/1')).toBe(1),
    );
    expect(callsTo(calls, 'POST /api/v1/quotes/Q-1/items')[0]!.body).toEqual({
      fileId: 'fil_9',
    });
    // 새 파일을 넣은 뒤에 옛 품목을 뺀다
    const order = calls.map((c) => `${c.method} ${c.path}`);
    expect(order.indexOf('POST /api/v1/quotes/Q-1/items')).toBeLessThan(
      order.indexOf('DELETE /api/v1/quotes/Q-1/items/1'),
    );
    await waitFor(() =>
      expect(
        document
          .querySelector('[data-item-no="2"]')
          ?.getAttribute('aria-current'),
      ).toBe('true'),
    );
    // 고객이 정해 둔 옛 파일 조건을 새 품목에 옮긴다
    const old = singleQuote().items[0]!.options;
    await waitFor(() =>
      expect(
        callsTo(calls, 'PATCH /api/v1/quotes/Q-1/items/2')[0]?.body,
      ).toMatchObject({
        materialCode: old.materialCode,
        quantity: old.quantity,
      }),
    );
  });
});

describe('QuoteEdit 파일 빼기', () => {
  const DELETE_ITEM_1 = 'DELETE /api/v1/quotes/Q-1/items/1';
  // 확인 창이 열려 있으면 뒤 화면이 접근성 트리에서 빠져서 탭은 품목 번호로 찾는다
  const tabOf = (itemNo: number) =>
    document.querySelector<HTMLButtonElement>(`[data-item-no="${itemNo}"]`);
  const askRemove = async (name: string) => {
    const remove = await screen.findByRole('button', { name: `${name} 삭제` });
    // 누른 버튼에 포커스가 있어야 닫힐 때 돌아갈 곳을 안다 (jsdom은 눌러도 포커스를 옮기지 않는다)
    remove.focus();
    fireEvent.click(remove);
    return within(
      await screen.findByRole('dialog', { name: '파일을 삭제할까요?' }),
    );
  };
  const dropFromServer = (itemNo: number) => {
    server = {
      ...server,
      items: server.items.filter((item) => item.itemNo !== itemNo),
    };
  };

  it('고른 탭의 ✕ → 확인 창 → 빼기로 품목을 빼고, 이웃 파일을 골라 화면을 다시 그린다', async () => {
    const calls = renderScreen(readyQuote(null));
    const dialog = await askRemove('bracket.stl');
    expect(dialog.getAllByText('bracket.stl').length).toBeGreaterThan(0);
    // 확인 창은 덜 위험한 '취소'에 먼저 포커스를 둔다
    expect(document.activeElement?.textContent).toBe('취소');
    expect(countCalls(calls, DELETE_ITEM_1)).toBe(0);
    fireEvent.click(dialog.getByRole('button', { name: '삭제하기' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(countCalls(calls, DELETE_ITEM_1)).toBe(1);
    expect(tabOf(1)).toBeNull();
    const lid = tabOf(2);
    expect(lid?.getAttribute('aria-current')).toBe('true');
    // 닫힌 뒤 포커스는 새로 고른 탭으로 (뺀 탭은 없어졌다)
    await waitFor(() => expect(document.activeElement).toBe(lid));
    expect(screen.getByRole('button', { name: 'lid.stl 삭제' })).toBeTruthy();
    // 파일이 하나 남으면 '다음 모델'을 두지 않고, 예상 금액은 남은 파일로 다시 계산한다
    expect(screen.queryByRole('button', { name: '다음 모델' })).toBeNull();
    await waitFor(() => {
      const last = callsTo(calls, ESTIMATE).at(-1);
      const sent = (last?.body as EstimateBody | undefined)?.items ?? [];
      expect(sent.map((item) => item.itemNo)).toEqual([2]);
    });
  });

  it('취소하면 빼지 않고 ✕로 포커스가 돌아간다', async () => {
    const calls = renderScreen(readyQuote(null));
    const dialog = await askRemove('bracket.stl');
    fireEvent.click(dialog.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(countCalls(calls, DELETE_ITEM_1)).toBe(0);
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'bracket.stl 삭제' }),
    );
  });

  it('마지막 파일을 빼면 모델 준비로 돌아가 파일 올리기 칸을 두고, 아래 바(견적 받기)는 두지 않는다 (S15P31D110-370, QA 72번)', async () => {
    renderScreen(singleQuote());
    const dialog = await askRemove('bracket.stl');
    fireEvent.click(dialog.getByRole('button', { name: '삭제하기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const pick = await screen.findByRole('button', { name: '파일 선택' });
    expect(screen.queryByText('3D 파일을 올려주세요')).toBeNull();
    expect(
      screen.getByRole('heading', { level: 1, name: '무엇을 만들까요?' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /견적 받기/ })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(pick));
  });

  it('다시 할 수 있는 실패는 확인 창 안에 알리고, 다시 누르면 뺀다', async () => {
    let fail = true;
    const calls = renderScreen(readyQuote(null), {
      removeItem: (itemNo) => {
        if (fail) return apiError(503, 'SERVICE_UNAVAILABLE');
        dropFromServer(itemNo);
        return json(200, server);
      },
    });
    const dialog = await askRemove('bracket.stl');
    fireEvent.click(dialog.getByRole('button', { name: '삭제하기' }));
    expect((await dialog.findByRole('alert')).textContent).toContain(
      '파일을 빼지 못했어요.',
    );
    expect(tabOf(1)).toBeTruthy();
    fail = false;
    fireEvent.click(dialog.getByRole('button', { name: '삭제하기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(countCalls(calls, DELETE_ITEM_1)).toBe(2);
    expect(tabOf(1)).toBeNull();
  });

  it('이미 빠진 품목(404)이면 안내하고 견적을 다시 읽는다', async () => {
    const calls = renderScreen(readyQuote(null), {
      removeItem: (itemNo) => {
        // 다른 탭에서 먼저 뺐다
        dropFromServer(itemNo);
        return apiError(404, 'NOT_FOUND');
      },
    });
    const dialog = await askRemove('bracket.stl');
    const loads = countCalls(calls, 'GET /api/v1/quotes/Q-1');
    fireEvent.click(dialog.getByRole('button', { name: '삭제하기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      (await screen.findByText('이미 빠진 파일이에요.')).closest(
        '[role=alert]',
      ),
    ).toBeTruthy();
    expect(countCalls(calls, 'GET /api/v1/quotes/Q-1')).toBe(loads + 1);
    await waitFor(() => expect(tabOf(1)).toBeNull());
    // 이미 빠져 있었던 것도 뺀 것과 같이 이웃 파일을 고르고 그 탭으로 포커스를 옮긴다
    expect(tabOf(2)?.getAttribute('aria-current')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(tabOf(2)));
  });

  it('견적을 받은 요청(409)이면 안내하고 다시 읽어 견적서로 간다', async () => {
    renderScreen(readyQuote(null), {
      removeItem: () => {
        server = { ...server, revisionNo: 1 } as DraftQuote;
        return apiError(409, 'QUOTE_NOT_EDITABLE');
      },
    });
    const dialog = await askRemove('bracket.stl');
    fireEvent.click(dialog.getByRole('button', { name: '삭제하기' }));
    expect(
      await screen.findByText('이미 견적을 받은 요청이에요.', {
        exact: false,
      }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith('/quotes/Q-1'),
    );
  });

  it('그 품목의 저장이 끝난 뒤 빼고, 늦게 온 저장 응답이 뺀 품목을 되살리지 않는다', async () => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls = renderScreen(readyQuote(null), { holdItem1: hold });
    await screen.findByRole('tab', { name: /제작 조건/ });
    showConditions();
    fireEvent.click(await screen.findByRole('button', { name: '수량 늘리기' }));
    const dialog = await askRemove('bracket.stl');
    fireEvent.click(dialog.getByRole('button', { name: '삭제하기' }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(countCalls(calls, DELETE_ITEM_1)).toBe(0);
    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const order = calls
      .map((c) => `${c.method} ${c.path}`)
      .filter((key) => key.endsWith('/items/1'));
    expect(order).toEqual([
      'PATCH /api/v1/quotes/Q-1/items/1',
      'DELETE /api/v1/quotes/Q-1/items/1',
    ]);
    expect(tabOf(1)).toBeNull();
  });

  // 마지막 파일을 빼면 모델 준비로 돌아가 대화 칸이 말로 만들기가 된다(되돌리기 카드는 없다, QA 72번 후속)
  it('AI가 채운 파일을 빼면 남은 희망 수령일만 되돌릴 수 있다', async () => {
    const calls = renderScreen(
      { ...draftQuote(), requestText: '5개, 다음 주까지' },
      {
        interpret: reply({
          items: [{ itemNo: 1, fields: { quantity: 5 }, evidence: {} }],
          common: { requestedDueDate: FUTURE_DATE, evidence: {} },
        }),
      },
    );
    await screen.findByRole('button', { name: '되돌리기' });
    const dialog = await askRemove('bracket.stl');
    fireEvent.click(dialog.getByRole('button', { name: '삭제하기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(tabOf(1)).toBeNull());

    fireEvent.click(
      await (await findChat()).findByRole('button', { name: '되돌리기' }),
    );
    await waitFor(() =>
      expect(
        callsTo(calls, 'PATCH /api/v1/quotes/Q-1').map((c) => c.body),
      ).toEqual([
        { requestedDueDate: FUTURE_DATE },
        { requestedDueDate: null },
      ]),
    );
    // 뺀 파일은 되돌리지 않는다 (없는 품목에 저장하지 않음)
    expect(callsTo(calls, PATCH_ITEM_1)).toHaveLength(1);
  });

  it('AI가 글을 읽는 동안에는 ✕를 누를 수 없다', async () => {
    renderScreen(
      readyQuote(
        interpretation({ round: 1, inProgress: true, baseVersion: null }),
      ),
    );
    const remove = await screen.findByRole('button', {
      name: 'bracket.stl 삭제',
    });
    expect(isDisabled(remove)).toBe(true);
  });
});

describe('QuoteEdit 분석 실패 파일 다시 분석', () => {
  const ANALYSIS_QUERY = 'GET /api/v1/files/fil_1/analysis';
  const FAILED: FileAnalysis = {
    ...ANALYSIS,
    status: 'FAILED',
    attempts: 3,
    failureReason: 'WORKER_ERROR',
    bboxMm: null,
    volumeMm3: null,
    computable: false,
    notice: {
      code: 'ANALYSIS_FAILED',
      message:
        '분석하지 못했어요. 다시 분석하거나(하루 3번), 그대로 검토를 요청할 수 있어요',
    },
    canRetry: true,
  };
  const QUEUED: FileAnalysis = {
    ...FAILED,
    status: 'QUEUED',
    attempts: 0,
    failureReason: null,
    notice: null,
    canRetry: false,
  };
  /** 서버가 들고 있는 1번 파일의 분석 상태 */
  let current: FileAnalysis;
  const showFailed = (
    reanalyze: (call: BackendCall) => Response | Promise<Response>,
    start: FileAnalysis = FAILED,
  ) => {
    current = start;
    return renderScreen(singleQuote(), {
      analysis: async () => json(200, current),
      reanalyze,
    });
  };
  // 탭 줄과 미리보기 안내 둘 다 파일 이름을 담아 탭은 품목 번호로 찾는다
  const fileTab = () =>
    document.querySelector<HTMLButtonElement>('[data-item-no="1"]')!;
  /** 다시 분석 실패 문구 (미리보기 자리의 '볼 수 없어요' 알림과 나눈다) */
  const reanalyzeAlerts = () =>
    screen
      .queryAllByRole('alert')
      .map((alert) => alert.textContent ?? '')
      .filter((text) => !text.includes('볼 수 없어요'));
  const reanalyzeButton = () =>
    screen.findByRole('button', { name: '다시 분석' });

  it('다시 분석할 수 있으면 안내 옆 버튼으로 보내고, 누르는 동안 다시 누를 수 없다', async () => {
    let answer: (() => void) | undefined;
    const calls = showFailed(async () => {
      await new Promise<void>((resolve) => (answer = resolve));
      current = QUEUED;
      return json(202, QUEUED);
    });
    const button = await reanalyzeButton();
    expect(fileTab().textContent).toContain('운영자 확인');

    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByRole('button', { name: '보내는 중' })).toSatisfy(
      isDisabled,
    );
    expect(callsTo(calls, REANALYZE)).toHaveLength(1);

    answer?.();
    // 받은 QUEUED로 분석 중 안내를 다시 보인다: 실패 안내 · 버튼은 거두고 탭은 '분석 중', 견적 받기는 끝날 때까지 막는다
    await waitFor(() => expect(fileTab().textContent).toContain('분석 중'));
    expect(screen.queryByText(/분석하지 못했어요/)).toBeNull();
    expect(screen.queryByRole('button', { name: '다시 분석' })).toBeNull();
    expect(screen.getByText(/분석이 끝날 때까지 기다려주세요/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /견적 받기/ })).toSatisfy(
      isDisabled,
    );
  });

  it('다시 분석이 끝나면 다시 묻다가 준비 상태를 바꾸고 예상 금액을 다시 계산한다', async () => {
    const calls = showFailed(() => {
      current = QUEUED;
      return json(202, QUEUED);
    });
    fireEvent.click(await reanalyzeButton());
    await waitFor(() => expect(fileTab().textContent).toContain('분석 중'));
    const estimatesBefore = callsTo(calls, ESTIMATE).length;
    const queriesBefore = countCalls(calls, ANALYSIS_QUERY);

    current = ANALYSIS;
    await waitFor(
      () => expect(fileTab().textContent).not.toContain('분석 중'),
      { timeout: 6000 },
    );
    expect(countCalls(calls, ANALYSIS_QUERY)).toBeGreaterThan(queriesBefore);
    expect(fileTab().textContent).not.toContain('운영자 확인');
    await waitFor(() =>
      expect(callsTo(calls, ESTIMATE).length).toBeGreaterThan(estimatesBefore),
    );
    expect(screen.getByText('42.0 × 30.0 × 18.0')).toBeTruthy();
  }, 10_000);

  it('하루 3번을 다 써 canRetry가 꺼져 있으면 버튼 없이 내일 다시 하거나 다른 파일로 바꾸라고 한다', async () => {
    showFailed(() => json(202, QUEUED), { ...FAILED, canRetry: false });
    expect(await screen.findByText(/오늘은 더 분석할 수 없어요/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '다시 분석' })).toBeNull();
  });

  it('409 ANALYSIS_IN_PROGRESS면 문구 없이 분석 중으로 바꾸고 바로 다시 묻는다', async () => {
    const calls = showFailed(() => {
      current = { ...QUEUED, status: 'RUNNING' };
      return apiError(409, 'ANALYSIS_IN_PROGRESS');
    });
    fireEvent.click(await reanalyzeButton());
    await waitFor(() => expect(fileTab().textContent).toContain('분석 중'));
    expect(reanalyzeAlerts()).toEqual([]);
    await waitFor(() => expect(countCalls(calls, ANALYSIS_QUERY)).toBe(2));
  });

  it.each([
    [
      '409 ANALYSIS_NOT_RETRYABLE',
      () => apiError(409, 'ANALYSIS_NOT_RETRYABLE'),
      '이 파일은 다시 분석할 수 없어요. 파일을 다시 올리거나 빼주세요.',
    ],
    [
      '429 REANALYZE_LIMIT',
      () => {
        current = { ...FAILED, canRetry: false };
        return json(429, {
          error: {
            code: 'RATE_LIMITED',
            message: 'RATE_LIMITED',
            details: { reason: 'REANALYZE_LIMIT' },
          },
        });
      },
      '오늘은 더 분석할 수 없어요. 내일 다시 하거나 다른 파일로 바꿔주세요.',
    ],
    [
      '410 FILE_DELETED',
      () => apiError(410, 'FILE_DELETED'),
      '삭제된 파일이에요. 빼고 다른 파일을 올려주세요.',
    ],
  ])(
    '%s는 안내 자리에 고객 문구로 알리고, 다시 눌러도 같아 버튼을 거두며 분석 상태를 다시 읽는다',
    async (_, reply, message) => {
      const calls = showFailed(reply);
      fireEvent.click(await reanalyzeButton());
      await waitFor(() => expect(reanalyzeAlerts()).toEqual([message]));
      expect(screen.queryByRole('button', { name: '다시 분석' })).toBeNull();
      await waitFor(() => expect(countCalls(calls, ANALYSIS_QUERY)).toBe(2));
    },
  );

  it('연결 · 서버 오류는 알리고 버튼을 두어 다시 보낼 수 있다', async () => {
    let tries = 0;
    const calls = showFailed(() => {
      tries += 1;
      if (tries === 1) return apiError(503, 'SERVICE_UNAVAILABLE');
      current = QUEUED;
      return json(202, QUEUED);
    });
    fireEvent.click(await reanalyzeButton());
    await waitFor(() =>
      expect(reanalyzeAlerts().join()).toContain('다시 분석하지 못했어요'),
    );
    fireEvent.click(await reanalyzeButton());
    await waitFor(() => expect(fileTab().textContent).toContain('분석 중'));
    expect(reanalyzeAlerts()).toEqual([]);
    expect(callsTo(calls, REANALYZE)).toHaveLength(2);
  });
});
