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
import type { DraftQuote, ItemOptionsPatch } from '../api/quotes-api';
import { applyOptionsPatch } from '../utils/item-options';
import {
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
import { useContext } from 'react';
import { ViewerMaterialContext } from '@/features/model-viewer/components/viewer-palette';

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
      return (
        <div
          data-testid="connected-scene"
          data-material={useContext(ViewerMaterialContext) ?? ''}
        />
      );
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
    'GET /api/v1/files/fil_1/download-url': () =>
      json(200, previewDownload('ORIGINAL')),
    'GET /preview': () => new Response('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3'),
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
            ...server.items[0],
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
    // 제작 조건 화면은 해석을 부르지 않는다(2차 QA 38번). 불렀는지 세려고 남겨 둔다
    [INTERPRET]: options.interpret ?? (() => json(200, interpretResult())),
    ...(options.reanalyze && { [REANALYZE]: options.reanalyze }),
  });
  render(<QuoteEdit />);
  return calls;
}

const callsTo = (calls: BackendCall[], key: string) =>
  calls.filter((c) => `${c.method} ${c.path.split('?')[0]}` === key);

// 잠긴 fieldset 안의 칸도 잠긴 것으로 친다 (input.disabled는 제 속성만 본다)
const isDisabled = (element: HTMLElement) => element.matches(':disabled');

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
  [[], false],
  [['DUE_DATE_TOO_SHORT'], true],
])(
  '서버 사유 %j면 빠른 수령일 사유 표시가 %s다 (화면이 날짜로 따로 판정하지 않는다, 2026-11-19)',
  async (codes, shown) => {
    renderScreen(
      {
        ...readyQuote(null),
        requestedDueDate: '2099-11-10',
      },
      {
        estimate: async (call) => {
          const response = await estimateReply(call).json();
          return json(200, {
            ...response,
            reviewRequired: true,
            reviewReasons: codes.map((code) => ({
              code,
              itemNo: null,
              ruleCode: null,
              threshold: null,
              limitKrw: null,
            })),
          });
        },
      },
    );
    // 미리보기 뒤에 상태 줄이 바뀐다. 여러 시험을 함께 돌리면 1초를 넘길 때가 있어 기다림을 늘린다
    await screen.findByText(
      '이대로 받으면 운영자 확인이 필요해요',
      {},
      { timeout: 5000 },
    );
    await waitFor(() =>
      expect(!!screen.queryByText('희망일이 예상 납기보다 빨라요')).toBe(shown),
    );
  },
);

it('견적 받기를 누르면 확인 창이 품목 이름 아래 그 품목의 사유 태그를 보인다 (2026-11-19)', async () => {
  const quote = readyQuote(null);
  renderScreen(quote, {
    estimate: async (call) => {
      const response = await estimateReply(call).json();
      return json(200, {
        ...response,
        reviewRequired: true,
        reviewItemNos: [1],
        reviewReasons: [
          {
            code: 'DFM_FAIL',
            itemNo: 1,
            ruleCode: 'MIN_WALL',
            threshold: 0.4,
            limitKrw: null,
          },
          {
            code: 'DUE_DATE_TOO_SHORT',
            itemNo: null,
            ruleCode: null,
            threshold: null,
            limitKrw: null,
          },
        ],
      });
    },
  });
  await screen.findByText(
    '이대로 받으면 운영자 확인이 필요해요',
    {},
    { timeout: 5000 },
  );
  fireEvent.click(screen.getByRole('button', { name: /견적 받기/ }));
  const confirm = await screen.findByRole('dialog', {
    name: '운영자 확인이 필요해요',
  });
  const name = quote.items[0].file.name ?? '';
  expect(
    within(confirm).getByRole('list', { name: `${name} 운영자 확인 사유` })
      .textContent,
  ).toBe('두께가 0.4mm보다 얇아요');
  expect(
    within(confirm).getByRole('list', { name: '견적 전체 운영자 확인 사유' })
      .textContent,
  ).toBe('희망일이 예상 납기보다 빨라요');
});

describe('QuoteEdit 제작 조건에는 AI가 없다 (2차 QA 38 · 3 · 33 · 10 · 29번)', () => {
  it('첫 화면 글 · 지난 해석 회차가 있어도 interpret를 부르지 않고, 대화 · 입력창 · 예시 칩 · 추천 · 파일 추가를 두지 않는다', async () => {
    const calls = renderScreen(
      singleQuote({
        requestText: '흰색으로 5개',
        interpretation: interpretation({
          questions: ['도색 색상을 알려 주세요.'],
        }),
      }),
    );
    const material = await screen.findByRole('radio', {
      name: '스탠다드 그레이',
    });
    // 분석이 끝나 미리보기를 부를 때까지 기다려도 해석은 부르지 않는다
    await waitFor(() => expect(countCalls(calls, ESTIMATE)).toBeGreaterThan(0));
    expect(countCalls(calls, INTERPRET)).toBe(0);
    expect(screen.queryByLabelText('AI에게 보낼 글')).toBeNull();
    expect(screen.queryByRole('region', { name: 'AI 대화 기록' })).toBeNull();
    expect(screen.queryByText('흰색으로 5개')).toBeNull();
    expect(screen.queryByText('도색 색상을 알려 주세요.')).toBeNull();
    expect(
      screen.queryByRole('button', { name: '다음 주 금요일까지' }),
    ).toBeNull();
    expect(screen.queryByText('추천')).toBeNull();
    expect(screen.queryByRole('button', { name: '파일 추가' })).toBeNull();
    expect(isDisabled(material)).toBe(false);
  });

  it('진행 중으로 남은 해석 회차가 있어도 조건 · 파일 빼기 · 견적 받기를 잠그지 않는다', async () => {
    const calls = renderScreen(
      readyQuote(
        interpretation({ round: 1, inProgress: true, baseVersion: null }),
      ),
    );
    const material = await screen.findByRole('radio', {
      name: '스탠다드 그레이',
    });
    expect(isDisabled(material)).toBe(false);
    expect(
      isDisabled(screen.getByRole('button', { name: 'bracket.stl 삭제' })),
    ).toBe(false);
    await waitFor(() =>
      expect(
        isDisabled(screen.getByRole('button', { name: /견적 받기/ })),
      ).toBe(false),
    );
    expect(countCalls(calls, INTERPRET)).toBe(0);
  });
});

describe('QuoteEdit 저장 실패 · 단위', () => {
  afterEach(() => setUploadUnit('MM'));

  it('조건을 저장하지 못하면 제작 조건 칸 밖에 오류를 보인다', async () => {
    renderScreen(singleQuote(), {
      patchItem1: () => apiError(500, 'INTERNAL_ERROR'),
    });

    fireEvent.click(
      await screen.findByRole('radio', { name: '스탠다드 화이트' }),
    );
    // 미리보기 오류와 별도로 저장 오류가 조건 칸 밖에 보여야 한다.
    const message = await screen.findByText(/처리하지 못했어요/);
    const alert = message.closest('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(
      screen.getByRole('region', { name: '제작 조건 내용' }).contains(alert),
    ).toBe(false);
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('표시 단위 환산은 원본 파일과 다음 업로드 단위를 바꾸지 않는다 (4차 QA 6)', async () => {
    setUploadUnit('MM');
    const calls = renderScreen(singleQuote());
    const group = await screen.findByRole('radiogroup', { name: '표시 단위' });
    await screen.findByText('크기 (mm)');

    fireEvent.click(within(group).getByRole('radio', { name: 'inch' }));
    expect(screen.getByText('크기 (inch)')).toBeTruthy();
    expect(screen.getByText(/in³$/)).toBeTruthy();
    // 표시 환산은 업로드에 저장한 원본 단위에 영향을 주지 않는다.
    expect(
      calls.some(
        (c) =>
          (c.method === 'POST' && c.path === '/api/v1/files') ||
          c.path.endsWith('/file'),
      ),
    ).toBe(false);
    expect(useUploadUnitStore.getState().unit).toBe('MM');
    expect(localStorage.getItem('flickdone-upload-unit')).toBe('MM');
    setUploadUnit('MM');
  });

  it.each(['MM', 'INCH'] as const)(
    '표시 단위를 바꾼 뒤 추가하는 STL은 원본 %s 단위로 업로드한다',
    async (originalUnit) => {
      setUploadUnit(originalUnit);
      uploadModel.mockImplementation(() => new Promise(() => {}));
      const objectUrl = vi
        .spyOn(URL, 'createObjectURL')
        .mockReturnValue('blob:unit-test');
      try {
        renderScreen(singleQuote());
        const group = await screen.findByRole('radiogroup', {
          name: '표시 단위',
        });
        const displayLabel = originalUnit === 'MM' ? 'inch' : 'mm';
        fireEvent.click(
          within(group).getByRole('radio', { name: displayLabel }),
        );
        const file = new File(['solid model'], 'unit-test.stl');
        fireEvent.drop(globalThis.window, {
          dataTransfer: { types: ['Files'], files: [file] },
        });
        expect(uploadModel).not.toHaveBeenCalled();
        const sourceUnit = await screen.findByRole('radiogroup', {
          name: '이 파일의 원본 단위',
        });
        expect(
          (
            within(sourceUnit).getByRole('radio', {
              name: 'mm',
            }) as HTMLInputElement
          ).checked,
        ).toBe(true);
        fireEvent.click(
          within(sourceUnit).getByRole('radio', {
            name: originalUnit === 'MM' ? 'mm' : 'inch',
          }),
        );
        // 더 고른 파일을 넣기 전에는 견적을 받지 않는다 (4차 QA 4 · 9번 병합)
        expect(
          (
            screen.getByRole('button', {
              name: /견적 받기/,
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(true);
        fireEvent.click(
          screen.getByRole('button', { name: '제작 조건 고르기' }),
        );
        await waitFor(() => expect(uploadModel).toHaveBeenCalled());
        expect(uploadModel.mock.calls[0][0]).toBe(file);
        expect(uploadModel.mock.calls[0][1]).toBe(originalUnit);
        expect(useUploadUnitStore.getState().unit).toBe(originalUnit);
      } finally {
        uploadModel.mockReset();
        objectUrl.mockRestore();
      }
    },
  );
});

describe('QuoteEdit 수량 기본값', () => {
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
    expect(callsTo(calls, PATCH_ITEM_1)[0].body).toMatchObject({
      materialCode: 'CLEAR',
    });
    await waitFor(() =>
      expect(screen.getByTestId('connected-scene').dataset.material).toBe(
        'CLEAR',
      ),
    );
  });

  it('제작 조건에서 내가 쓴 글 카드 · 원문 펼치기 · 입력창을 두지 않는다', async () => {
    phone();
    renderScreen(singleQuote({ requestText: '흰색으로 5개' }), {
      analysis: RUNNING,
    });
    await screen.findByRole('region', { name: '제작 조건 내용' });
    expect(screen.queryByText('내가 쓴 글')).toBeNull();
    expect(screen.queryByRole('button', { name: '원문 보기' })).toBeNull();
    expect(screen.queryByLabelText('AI에게 보낼 글')).toBeNull();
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

  it('PDF를 올려 견적에 붙이면 이름 · 빼기를 보이고, AI 대화로 읽히라고 하지 않는다', async () => {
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
    // 제작 조건에는 AI 대화가 없어 사양서를 보내라는 안내 · 예시 칩도 없다 (2차 QA 38 · 37번)
    expect(screen.queryByText('사양서를 붙였어요')).toBeNull();
    expect(
      screen.queryByRole('button', { name: /사양서대로 채워줘/ }),
    ).toBeNull();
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
    expect(server.specFile).toBeNull();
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

  it('읽지 못한 사양서가 있어도 사양서 태그를 붙이지 않는다(사양서는 검토 사유가 아님, 2026-11-19)', async () => {
    renderScreen(
      {
        ...readyQuote(null),
        specFile: { fileId: 'fil_spec', name: 'spec.pdf', interpreted: false },
      },
      {
        estimate: async (call) => {
          const response = await estimateReply(call).json();
          return json(200, { ...response, reviewRequired: true });
        },
      },
    );

    await screen.findByText('이대로 받으면 운영자 확인이 필요해요');
    expect(screen.queryByText('사양서 확인')).toBeNull();
    expect(screen.queryByText(/AI 대화로 사양서/)).toBeNull();
  });

  it('견적 응답에 붙은 사양서가 있으면 새 탭에서도 이름 · 빼기를 보인다', async () => {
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
  });

  it('붙어 있던 사양서를 빼면 서버에서도 뺀다', async () => {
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
    fireEvent.click(removeButton);

    await screen.findByRole('button', { name: '도면 · 사양서 첨부' });
    expect(callsTo(calls, PATCH_QUOTE).map((c) => c.body)).toEqual([
      { specFileId: null },
    ]);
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

    fireEvent.click(screen.getByRole('button', { name: /^lid/ }));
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
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:replacement');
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

    expect(uploadModel).not.toHaveBeenCalled();
    expect(countCalls(calls, 'DELETE /api/v1/quotes/Q-1/items/1')).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: '제작 조건 고르기' }));
    await waitFor(() =>
      expect(countCalls(calls, 'DELETE /api/v1/quotes/Q-1/items/1')).toBe(1),
    );
    expect(callsTo(calls, 'POST /api/v1/quotes/Q-1/items')[0].body).toEqual({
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
    const old = singleQuote().items[0].options;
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
    // 파일이 남으면 견적은 그대로라 견적 삭제를 알리지 않는다
    expect(dialog.queryByText(/작성 중 견적도 삭제돼요/)).toBeNull();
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

  it('마지막 파일을 삭제하면 견적도 삭제된다고 알리고, 삭제하면 새 견적 시작 화면으로 이동한다 (2차 QA 6번)', async () => {
    renderScreen(singleQuote());
    const dialog = await askRemove('bracket.stl');
    expect(
      dialog.getByText('마지막 파일을 삭제하면 작성 중 견적도 삭제돼요.'),
    ).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: '삭제하기' }));
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith('/quote/new'),
    );
  });

  it('선택한 새 파일이 있는 동안 마지막 기존 파일을 빼면 견적을 보존한다 (!402 리뷰)', async () => {
    // 올리기가 끝나지 않게 둔다 (빼기가 먼저 끝나는 경우)
    uploadModel.mockImplementation(() => new Promise(() => {}));
    // 빼고 나면 모델 준비 칸이 올리는 파일을 미리 보여 준다. jsdom에는 파일 주소 만들기가 없어 정한다
    const objectUrl = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:more');
    try {
      const calls = renderScreen(singleQuote());
      await screen.findByRole('radio', { name: '스탠다드 그레이' });
      fireEvent.drop(globalThis.window, {
        dataTransfer: {
          types: ['Files'],
          files: [new File(['solid a'], 'more.stl')],
        },
      });
      await screen.findByRole('button', { name: 'more.stl' });
      expect(uploadModel).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'bracket.stl 빼기' }));
      const dialog = within(
        await screen.findByRole('dialog', { name: '파일을 삭제할까요?' }),
      );
      // 견적은 남으므로 견적 삭제를 알리지 않는다
      expect(dialog.queryByText(/작성 중 견적도 삭제돼요/)).toBeNull();
      fireEvent.click(dialog.getByRole('button', { name: '삭제하기' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(calls.find((c) => c.method === 'DELETE')?.path).toBe(
        '/api/v1/quotes/Q-1/items/1?keepQuote=true',
      );
      expect(router.replace).not.toHaveBeenCalled();
    } finally {
      uploadModel.mockReset();
      objectUrl.mockRestore();
    }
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
    await screen.findByRole('region', { name: '제작 조건 내용' });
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
