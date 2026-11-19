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
import { BufferGeometry, Matrix4 } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/features/auth/stores/session-store';
import type { UserRole } from '@/features/auth/types/session';
import {
  previewAnalysis,
  previewDownload,
  previewFile,
} from '@/features/model-viewer/utils/test-preview';
import { setAccessToken } from '@/lib/api';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import {
  manualDeletedItem,
  pricedItem,
  richDetail,
  unpricedItem,
} from './review-queue.fixtures';
import { ReviewTaskSelection } from './review-task-selection';

vi.mock('@/features/model-viewer/utils/parse-model', () => ({
  // 파일 좌표 그대로 그린다고 두어, 점 좌표에 단위 변환만 남게 한다
  parseModel: async () => ({
    geometry: new BufferGeometry(),
    sourceToScene: new Matrix4(),
  }),
}));
vi.mock('next/dynamic', () => ({
  default: () =>
    function Scene({
      label,
      markers,
    }: {
      label: string;
      markers?: { key: string; point: number[] }[];
    }) {
      return (
        <div data-testid="scene" data-markers={JSON.stringify(markers ?? [])}>
          {label} 미리보기
        </div>
      );
    },
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setAccessToken(null);
  useSessionStore.setState({ status: 'guest', user: null });
});

const excludedItem = () =>
  pricedItem({
    wallExcludedObservation: {
      minimumMm: 0.072,
      pointMm: [25.4, 50.8, 12.7],
      hitPointMm: [25.4, 50.8, 12.628],
    },
  });

function setup(
  role: UserRole,
  items = [pricedItem(), unpricedItem(), manualDeletedItem()],
  reasons = richDetail().reasons,
) {
  setAccessToken('staff-test-token');
  useSessionStore.setState({
    status: 'authenticated',
    user: {
      publicId: 'usr_staff',
      name: null,
      phone: null,
      email: 'staff@example.test',
      role,
    },
  });
  render(
    <ReviewTaskSelection
      state={{
        status: 'ready',
        data: richDetail({ items, reasons }),
        loadedAt: 0,
        refreshing: false,
        stale: false,
      }}
      retry={vi.fn()}
      refresh={vi.fn()}
      clearHref="/backoffice/ops/reviews"
    />,
  );
}

function routes(fileId: string, source: 'PREVIEW' | 'ORIGINAL' = 'PREVIEW') {
  const path = `/api/v1/files/${fileId}`;
  return {
    [`GET ${path}`]: () => json(200, { ...previewFile, fileId }),
    [`GET ${path}/analysis`]: () => json(200, previewAnalysis),
    [`GET ${path}/download-url`]: () =>
      json(200, {
        ...previewDownload(source),
        url: `https://storage.example.test/${fileId}`,
      }),
    [`GET /${fileId}`]: () => new Response(new Uint8Array([1, 2, 3])),
  };
}

function modelButton(itemNo: number) {
  return within(
    screen.getByRole('listitem', { name: `품목 ${itemNo}` }),
  ).getByRole('button', { name: '3D 모델 보기' });
}

describe('검토 품목 3D 모델', () => {
  it.each(['OPERATOR', 'ADMIN'] as const)(
    '%s가 선택한 모델만 PREVIEW로 불러온다',
    async (role) => {
      const calls = fakeBackend(routes('file-1'));
      setup(role);
      expect(calls).toHaveLength(0);
      fireEvent.click(modelButton(1));
      const dialog = within(
        screen.getByRole('dialog', { name: '품목 1 3D 모델' }),
      );
      await dialog.findByText('bracket 미리보기');
      expect(
        calls.some(({ path }) => path === '/api/v1/files/file-1/analysis'),
      ).toBe(true);
      const download = calls.find(({ path }) =>
        path.endsWith('/download-url?purpose=PREVIEW'),
      );
      expect(download?.path).toBe(
        '/api/v1/files/file-1/download-url?purpose=PREVIEW',
      );
      expect(download?.headers.get('Authorization')).toBe(
        'Bearer staff-test-token',
      );
      expect(calls.every(({ path }) => !path.includes('file-2'))).toBe(true);
      expect(
        calls
          .find(({ path }) => path === '/file-1')
          ?.headers.has('Authorization'),
      ).toBe(false);
    },
  );

  it('닫은 품목의 늦은 응답이 다음 품목으로 섞이지 않는다', async () => {
    let releaseFirst!: () => void;
    const pending = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const calls = fakeBackend({
      ...routes('file-1'),
      ...routes('file-2'),
      'GET /api/v1/files/file-1': async () => {
        await pending;
        return json(200, { ...previewFile, fileId: 'file-1' });
      },
    });
    setup('OPERATOR');
    fireEvent.click(modelButton(1));
    await waitFor(() =>
      expect(calls.some(({ path }) => path === '/api/v1/files/file-1')).toBe(
        true,
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    fireEvent.click(modelButton(2));
    const dialog = within(
      screen.getByRole('dialog', { name: '품목 2 3D 모델' }),
    );
    await dialog.findByText('broken 미리보기');
    await act(async () => releaseFirst());
    expect(dialog.queryByText('bracket 미리보기')).toBeNull();
    expect(calls.some(({ path }) => path.includes('file-1/download-url'))).toBe(
      false,
    );
  });

  it('삭제된 품목에는 버튼을 표시하지 않고 서버 권한 오류를 안내한다', async () => {
    const calls = fakeBackend({
      ...routes('file-1'),
      'GET /api/v1/files/file-1/download-url': () => apiError(403, 'FORBIDDEN'),
    });
    setup('OPERATOR');
    expect(
      within(screen.getByRole('listitem', { name: '품목 3' })).queryByRole(
        'button',
        { name: '3D 모델 보기' },
      ),
    ).toBeNull();
    fireEvent.click(modelButton(1));
    const alert = await within(screen.getByRole('dialog')).findByRole('alert');
    expect(alert.textContent).toContain('접근 권한을 확인해주세요');
    expect(
      calls.some(({ path }) => path === '/file-1' || path.includes('file-3')),
    ).toBe(false);
  });
});

/** 벽 두께 판정 불확실 근거 (S15P31D110-427). 판정은 바꾸지 않고 표시만 한다 */
describe('벽 두께 제외 관측', () => {
  const markers = () =>
    JSON.parse(
      screen.getByTestId('scene').getAttribute('data-markers') ?? '[]',
    ) as { key: string; point: number[]; to?: number[] }[];
  const uncertain = [{ code: 'MIN_WALL_UNCERTAIN', itemNo: 1 }];
  const dfm = () => {
    const region = within(
      screen.getByRole('listitem', { name: '품목 1' }),
    ).getByRole('region', { name: 'DFM 규칙별 결과' });
    return {
      open: region.querySelector('details')!.open,
      summary: region.querySelector('summary')!.textContent ?? '',
    };
  };

  it('판정 불확실 품목은 펼쳐 두고 접힌 줄과 카드에 제외 관측을 적는다', () => {
    setup('OPERATOR', [excludedItem()], uncertain);
    const item = within(screen.getByRole('listitem', { name: '품목 1' }));
    expect(dfm().open).toBe(true);
    expect(dfm().summary).toContain('제외 관측 0.072 mm');
    expect(item.getByText('측정 1.2 mm · 기준 0.8 mm')).toBeTruthy();
    expect(
      item.getByText(
        /판정에는 넣지 않았어요\. 이 거리를 넣으면 판정이 나빠져서 검토로 왔어요\. 위치는 3D 모델 보기/,
      ),
    ).toBeTruthy();
  });

  it('판정에 영향이 없으면 접힌 줄에는 올리지 않고 카드에만 적는다', () => {
    const base = excludedItem();
    const passOnly = {
      ...base,
      dfm: {
        verdict: 'PASS' as const,
        checks: base.dfm.checks.filter(
          ({ ruleCode }) => ruleCode === 'MIN_WALL',
        ),
      },
    };
    setup('OPERATOR', [passOnly], [{ code: 'HIGH_AMOUNT' }]);
    expect(dfm().open).toBe(false);
    expect(dfm().summary).not.toContain('제외 관측');
    const item = within(screen.getByRole('listitem', { name: '품목 1' }));
    expect(item.getByText('제외 관측 0.072 mm')).toBeTruthy();
    expect(item.queryByText(/검토로 왔어요/)).toBeNull();
  });

  it('없으면 카드에 적지 않고 3D에도 점을 찍지 않는다', async () => {
    fakeBackend(routes('file-1'));
    setup('OPERATOR', [pricedItem()], uncertain);
    expect(screen.queryByText(/제외 관측/)).toBeNull();
    fireEvent.click(modelButton(1));
    await screen.findByTestId('scene');
    expect(markers()).toEqual([]);
    expect(screen.queryByText(/빨간 점/)).toBeNull();
  });

  it('PREVIEW 메시(mm)에는 mm 좌표 그대로 두 점을 찍어 잇고 무엇인지 적는다', async () => {
    fakeBackend(routes('file-1', 'PREVIEW'));
    setup('OPERATOR', [excludedItem()]);
    fireEvent.click(modelButton(1));
    const dialog = within(
      screen.getByRole('dialog', { name: '품목 1 3D 모델' }),
    );
    await dialog.findByTestId('scene');
    expect(markers()).toEqual([
      {
        key: 'wall-excluded',
        point: [25.4, 50.8, 12.7],
        to: [25.4, 50.8, 12.628],
      },
    ]);
    expect(
      dialog.getByText(
        /빨간 점에서 작은 점까지: 벽 두께 제외 관측 0\.072 mm\./,
      ),
    ).toBeTruthy();
  });

  it('원본(inch 파일)에는 두 점 모두 inch로 바꿔 찍는다', async () => {
    fakeBackend(routes('file-1', 'ORIGINAL'));
    setup('OPERATOR', [excludedItem()]);
    fireEvent.click(modelButton(1));
    await screen.findByTestId('scene');
    const [marker] = markers();
    expect(marker.key).toBe('wall-excluded');
    [1, 2, 0.5].forEach((value, index) =>
      expect(marker.point[index]).toBeCloseTo(value, 9),
    );
    [1, 2, 12.628 / 25.4].forEach((value, index) =>
      expect(marker.to?.[index]).toBeCloseTo(value, 9),
    );
  });
});

/** 메시 오류 개수 · 밀폐 공동 · 사유 근거 한 줄 (S15P31D110-435) */
describe('형상 근거', () => {
  const meshItem = () =>
    pricedItem({
      dfm: {
        verdict: 'FAIL',
        checks: [
          {
            ruleCode: 'MESH_ERROR',
            verdict: 'FAIL',
            measured: null,
            threshold: null,
            explanation: null,
            explanationSource: 'DEFAULT',
          },
          {
            ruleCode: 'ENCLOSED_CAVITY',
            verdict: 'PASS',
            measured: 0,
            threshold: 0,
            explanation: null,
            explanationSource: 'DEFAULT',
          },
        ],
      },
      meshErrors: {
        boundaryEdgeCount: 8,
        holeCount: 2,
        nonManifoldEdgeCount: 1,
        nonManifoldVertexCount: 0,
        selfIntersection: 'FOUND',
        selfIntersectionPointMm: [1, 2, 3],
      },
    });

  it('MESH_ERROR 카드에 개수를, 밀폐 공동은 말로 적고, 사유 근거 한 줄을 보인다', () => {
    setup(
      'OPERATOR',
      [meshItem()],
      [
        {
          code: 'DFM_FAIL',
          itemNo: 1,
          detail: 'FAIL MESH_ERROR(열린 구멍 2개 · 교차 면 있음)',
        },
      ],
    );
    const item = within(screen.getByRole('listitem', { name: '품목 1' }));
    expect(item.getByText('열린 구멍')).toBeTruthy();
    expect(item.getByText('2개 (열린 모서리 8개)')).toBeTruthy();
    expect(item.getByText('모서리 1개 · 꼭짓점 0개')).toBeTruthy();
    expect(item.getByText('교차 면 있음')).toBeTruthy();
    expect(item.getByText('내부 공간 없음')).toBeTruthy();
    expect(item.queryByText(/측정 0 · 기준 0/)).toBeNull();
    const reasons = within(
      screen.getByRole('region', { name: '선택한 검토 사유' }),
    );
    expect(
      reasons.getByText('FAIL MESH_ERROR(열린 구멍 2개 · 교차 면 있음)'),
    ).toBeTruthy();
  });

  it('수리에 성공해 WARN인 메시 오류에는 고친 메시 기준 0개를 붙이지 않는다 (!436 리뷰 P4)', () => {
    const repaired = meshItem();
    repaired.dfm.checks[0] = {
      ...repaired.dfm.checks[0]!,
      verdict: 'WARN',
    };
    repaired.meshErrors = {
      boundaryEdgeCount: 0,
      holeCount: 0,
      nonManifoldEdgeCount: 0,
      nonManifoldVertexCount: 0,
      selfIntersection: 'NONE',
      selfIntersectionPointMm: null,
    };
    setup('OPERATOR', [repaired]);
    const item = within(screen.getByRole('listitem', { name: '품목 1' }));
    expect(item.queryByText('열린 구멍')).toBeNull();
    expect(item.queryByText('형상 문제')).toBeNull();
  });

  it('메시 오류 기록이 없는 옛 분석은 판정만 보인다', () => {
    setup('OPERATOR', [{ ...meshItem(), meshErrors: null }]);
    const item = within(screen.getByRole('listitem', { name: '품목 1' }));
    expect(item.queryByText('열린 구멍')).toBeNull();
    expect(item.getByText('메시 오류')).toBeTruthy();
  });
});
