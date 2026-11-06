import { describe, expect, it } from 'vitest';
import type { FileAnalysis } from '@/features/files/api/files-api';
import type { DraftQuoteItem } from '../api/quotes-api';
import {
  hasAnalyzingFile,
  itemReadiness,
  readinessSummary,
  type ItemReadiness,
} from './item-readiness';

function item(
  options: Partial<DraftQuoteItem['options']> = {},
): DraftQuoteItem {
  return {
    itemNo: 1,
    file: { fileId: 'fil_1', name: 'bracket.stl' },
    draftOptions: null,
    options: {
      materialCode: 'STD_GREY',
      quantity: 5,
      finishCodes: [],
      layerHeightMm: null,
      ...options,
    },
  };
}

function analysis(patch: Partial<FileAnalysis> = {}): FileAnalysis {
  return {
    status: 'SUCCEEDED',
    attempts: 1,
    failureReason: null,
    measuredTarget: 'ORIGINAL',
    repairStatus: 'NOT_NEEDED',
    bboxMm: { x: 1, y: 1, z: 1 },
    volumeMm3: 1,
    surfaceAreaMm2: 1,
    overhangRatio: 0,
    isWatertight: true,
    isManifold: true,
    hasSelfIntersection: false,
    computable: true,
    notice: null,
    canRetry: false,
    ...patch,
  };
}

describe('itemReadiness', () => {
  it('재질 · 수량이 있고 분석이 끝나면 준비됨', () => {
    expect(itemReadiness(item(), analysis())).toBe('ready');
  });

  it('고객이 할 일을 분석 중보다 먼저 보여 준다', () => {
    const running = analysis({ status: 'RUNNING' });
    expect(itemReadiness(item({ materialCode: null }), running)).toBe(
      'needsMaterial',
    );
    expect(itemReadiness(item({ quantity: null }), running)).toBe(
      'needsQuantity',
    );
    expect(itemReadiness(item(), running)).toBe('analyzing');
    expect(itemReadiness(item(), undefined)).toBe('analyzing');
  });

  it('파일을 읽지 못하면 무엇보다 먼저 교체 필요', () => {
    const parseError = analysis({
      status: 'FAILED',
      failureReason: 'PARSE_ERROR',
    });
    expect(itemReadiness(item({ materialCode: null }), parseError)).toBe(
      'replace',
    );
  });

  it('분석 상태를 거듭 못 읽으면 분석 중 대신 확인 실패 (견적 받기는 막지 않는다)', () => {
    expect(itemReadiness(item(), undefined, true)).toBe('checkFailed');
    expect(itemReadiness(item({ materialCode: null }), undefined, true)).toBe(
      'needsMaterial',
    );
    expect(
      readinessSummary([{ name: 'a.stl', readiness: 'checkFailed' }]).allReady,
    ).toBe(true);
  });

  it('분석 실패 · 수리 실패는 운영자 확인으로 견적을 받을 수 있다', () => {
    expect(
      itemReadiness(
        item(),
        analysis({ status: 'FAILED', failureReason: 'WORKER_ERROR' }),
      ),
    ).toBe('review');
    expect(itemReadiness(item(), analysis({ computable: false }))).toBe(
      'review',
    );
  });
});

describe('hasAnalyzingFile', () => {
  it('재질이 비어 있어도 분석 상태를 직접 보고, 거듭 조회하지 못한 파일은 기다리지 않는다', () => {
    const done = { fil_1: analysis(), fil_2: analysis({ status: 'FAILED' }) };
    expect(hasAnalyzingFile(['fil_1', 'fil_2'], done, new Set())).toBe(false);
    expect(
      hasAnalyzingFile(
        ['fil_1', 'fil_3'],
        { ...done, fil_3: analysis({ status: 'RUNNING' }) },
        new Set(),
      ),
    ).toBe(true);
    // 아직 조회 전인 파일도 기다린다 (곧 분석이 끝나 판이 바뀔 수 있음)
    expect(hasAnalyzingFile(['fil_1', 'fil_4'], done, new Set())).toBe(true);
    expect(hasAnalyzingFile(['fil_1', 'fil_4'], done, new Set(['fil_4']))).toBe(
      false,
    );
  });
});

describe('readinessSummary', () => {
  it('준비된 수와 남은 할 일을 한 줄로', () => {
    const summary = readinessSummary([
      { name: 'bracket.stl', readiness: 'needsMaterial' },
      { name: 'housing.obj', readiness: 'analyzing' },
      { name: 'gear_old.stl', readiness: 'replace' },
      { name: 'lid.stl', readiness: 'review' },
    ]);

    expect(summary).toEqual({
      readyCount: 1,
      allReady: false,
      estimable: false,
      hasNote: true,
      text: '준비된 파일 1 / 4 · 재질을 골라주세요 · gear_old.stl을 바꿔주세요 · 분석이 끝날 때까지 기다려주세요',
    });
  });

  it('모두 준비돼도 확인 실패 안내가 있으면 알릴 말이 있다', () => {
    expect(
      readinessSummary([{ name: 'a.stl', readiness: 'ready' }]).hasNote,
    ).toBe(false);
    expect(
      readinessSummary([{ name: 'a.stl', readiness: 'checkFailed' }]),
    ).toEqual(expect.objectContaining({ allReady: true, hasNote: true }));
  });

  it('모두 준비되면 allReady, 파일이 없으면 아님', () => {
    expect(
      readinessSummary([{ name: 'a.stl', readiness: 'ready' }]).allReady,
    ).toBe(true);
    expect(readinessSummary([]).allReady).toBe(false);
  });

  it('파일이 없으면(마지막 파일을 뺌) 개수 대신 파일을 올려달라고 한다', () => {
    expect(readinessSummary([])).toEqual(
      expect.objectContaining({
        allReady: false,
        estimable: false,
        hasNote: true,
        text: '파일을 올려주세요',
      }),
    );
  });

  it('준비된 파일이 하나라도 있으면 다른 파일이 분석 중 · 재질 필요여도 미리 계산하고, 바꿔야 할 파일이 있으면 하지 않는다', () => {
    const estimable = (...readiness: ItemReadiness[]) =>
      readinessSummary(
        readiness.map((r, i) => ({ name: `${i}.stl`, readiness: r })),
      ).estimable;

    expect(estimable('ready', 'analyzing', 'needsMaterial')).toBe(true);
    expect(estimable('review', 'needsQuantity')).toBe(true);
    expect(estimable('checkFailed')).toBe(true);
    expect(estimable('analyzing', 'needsMaterial')).toBe(false);
    expect(estimable('ready', 'replace')).toBe(false);
    expect(estimable()).toBe(false);
  });
});
