// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReviewResourceState } from '../hooks/use-review-resource';
import type { ReviewTaskDetail } from '../types';
import { ReviewActions } from './review-actions';
import {
  manualDeletedItem,
  pricedItem,
  richDetail,
  unpricedItem,
} from './review-queue.fixtures';
import { ReviewTaskSelection } from './review-task-selection';

afterEach(cleanup);

type Ready = Extract<
  ReviewResourceState<ReviewTaskDetail>,
  { status: 'ready' }
>;
const ready = (
  data: ReviewTaskDetail,
  patch: Partial<Ready> = {},
): ReviewResourceState<ReviewTaskDetail> => ({
  status: 'ready',
  data,
  loadedAt: 0,
  refreshing: false,
  stale: false,
  ...patch,
});
function renderSelection(
  state: ReviewResourceState<ReviewTaskDetail>,
  handlers: { retry?: () => void; refresh?: () => void } = {},
) {
  return render(
    <ReviewTaskSelection
      state={state}
      retry={handlers.retry ?? vi.fn()}
      refresh={handlers.refresh ?? vi.fn()}
      clearHref="/backoffice/ops/reviews?status=OPEN"
    />,
  );
}
const item = (no: number) =>
  screen.getByRole('listitem', { name: `품목 ${no}` });
const part = (no: number, title: string | RegExp) =>
  within(item(no)).getByRole('region', { name: title });

describe('검토 상세: 운영자용 정보', () => {
  it('검토 사유·고객 요청·합계·납기를 보인다', () => {
    renderSelection(ready(richDetail()));
    const panel = document.body;
    expect(panel.textContent).toContain('고액 견적 · 견적 전체');
    expect(panel.textContent).toContain('형상 분석 실패 · 품목 2');
    expect(
      screen.getByRole('region', { name: '고객 요청' }).textContent,
    ).toContain('도장 색상은 무광 회색으로 부탁드립니다.');
    expect(screen.getByText('납기 우선입니다.')).toBeTruthy();
    const totals = screen.getByRole('region', { name: '견적 합계' });
    expect(totals.textContent).toContain('754,092원');
    expect(totals.textContent).toContain('75,409원');
    expect(totals.textContent).toContain('829,501원');
    expect(totals.textContent).toContain('6영업일');
    expect(screen.getByText('1차 · 고객 요청')).toBeTruthy();
    expect(screen.getByText('hong@example.com')).toBeTruthy();
  });

  it('품목의 단가·원가·마진·RAG 계수를 운영자에게 보인다', () => {
    renderSelection(ready(richDetail()));
    const price = part(1, '단가·원가');
    for (const text of [
      '엔진 계산',
      '13,268원',
      '×0.95',
      '2,000원',
      '254,092원',
      '6영업일',
      '5,318원',
      '819원',
      '3,691원',
      '×1.2048',
      '×1.2836',
      '9,828원',
      '35%',
      '3,440원',
    ]) {
      expect(price.textContent, text).toContain(text);
    }
    const options = part(1, '제작 조건');
    expect(options.textContent).toContain('ABS_LIKE');
    expect(options.textContent).toContain('0.05mm');
    expect(options.textContent).toContain('SANDING, PAINT');
    expect(options.textContent).toContain('X축 세움');
    expect(options.textContent).toContain('무광 도장');
  });

  it('DFM 규칙별 판정과 측정값·기준값·설명을 보인다', () => {
    renderSelection(ready(richDetail()));
    const dfm = part(1, 'DFM 규칙별 결과');
    // 규칙 이름·단위는 05 견적서와 같다(오버행은 %, 벽 두께는 mm)
    expect(dfm.textContent).toContain('과다 서포트');
    expect(dfm.textContent).toContain('OVERHANG');
    expect(dfm.textContent).toContain('측정 41% · 기준 30%');
    expect(dfm.textContent).toContain('서포트 자국이 남을 수 있어요');
    expect(dfm.textContent).toContain('최소 벽 두께');
    expect(dfm.textContent).toContain('측정 1.2 mm · 기준 0.8 mm');
    expect(dfm.querySelector('[data-status="WARN"]')).toBeTruthy();
    expect(dfm.querySelector('[data-status="PASS"]')).toBeTruthy();
    // 설명이 없는 규칙에 빈 문단을 만들지 않는다
    expect(dfm.querySelectorAll('li')).toHaveLength(2);
    expect(part(2, 'DFM 규칙별 결과').textContent).toContain(
      '판정하지 못한 품목이라 규칙별 결과가 없어요.',
    );
  });

  it('DFM 규칙 이름과 측정값 단위가 05 견적서와 같다', () => {
    const rule = (
      ruleCode:
        | 'BUILD_VOLUME'
        | 'MESH_ERROR'
        | 'MIN_WALL'
        | 'MIN_FEATURE'
        | 'OVERHANG'
        | 'ENCLOSED_CAVITY',
      measured: number | null,
      threshold: number | null,
    ) => ({
      ruleCode,
      verdict: 'WARN' as const,
      measured,
      threshold,
      explanation: null,
      explanationSource: 'DEFAULT' as const,
    });
    renderSelection(
      ready(
        richDetail({
          items: [
            pricedItem({
              dfm: {
                verdict: 'WARN',
                checks: [
                  rule('BUILD_VOLUME', 120, 256),
                  rule('MESH_ERROR', 0, null),
                  rule('MIN_WALL', 0.35, 0.4),
                  rule('MIN_FEATURE', 0.2, 0.3),
                  rule('OVERHANG', 0.411, 0.3),
                  rule('ENCLOSED_CAVITY', null, null),
                ],
              },
            }),
          ],
        }),
      ),
    );
    const dfm = part(1, 'DFM 규칙별 결과');
    const row = (code: string) => within(dfm).getByText(code).closest('li')!;
    expect(row('BUILD_VOLUME').textContent).toContain('빌드 사이즈');
    expect(row('BUILD_VOLUME').textContent).toContain('측정 120 · 기준 256');
    expect(row('BUILD_VOLUME').textContent).not.toContain('mm');
    expect(row('MESH_ERROR').textContent).toContain('메시 오류');
    // 0은 값이 없는 것과 다르다
    expect(row('MESH_ERROR').textContent).toContain('측정 0');
    expect(row('MIN_WALL').textContent).toContain('최소 벽 두께');
    expect(row('MIN_WALL').textContent).toContain('측정 0.35 mm · 기준 0.4 mm');
    expect(row('MIN_FEATURE').textContent).toContain('미세 피처');
    expect(row('MIN_FEATURE').textContent).toContain(
      '측정 0.2 mm · 기준 0.3 mm',
    );
    expect(row('OVERHANG').textContent).toContain('과다 서포트');
    expect(row('OVERHANG').textContent).toContain('측정 41% · 기준 30%');
    expect(row('ENCLOSED_CAVITY').textContent).toContain('밀폐 공동');
    expect(row('ENCLOSED_CAVITY').textContent).not.toContain('측정');
  });

  it('RAG 근거를 표로 보이고 계수에서 뺀 건을 구분한다', () => {
    renderSelection(ready(richDetail()));
    const rag = part(1, '유사 이력 근거 · 2건');
    const rows = within(rag).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(within(rows[1]).getByText('H-2026-0001')).toBeTruthy();
    expect(rows[1].textContent).toContain('0.9123');
    expect(rows[1].textContent).toContain('1.2423');
    expect(rows[1].textContent).toContain('반영');
    expect(rows[2].textContent).toContain('제외');
    expect(part(2, '유사 이력 근거 · 0건').textContent).toContain(
      '참고한 유사 이력이 없어요.',
    );
  });

  it('가격이 없는 품목을 구분하고 분석 오류를 텍스트로만 보인다', () => {
    renderSelection(ready(richDetail()));
    expect(within(item(1)).queryByText('가격 없음')).toBeNull();
    expect(within(item(2)).getByText('가격 없음')).toBeTruthy();
    const price = part(2, '단가·원가');
    expect(price.textContent).toContain('자동으로 가격을 계산하지 못한 품목');
    expect(price.textContent).toContain('품목 조정에서 가격을 확정해야 해요');
    expect(price.textContent).toContain('검토 후 확정');
    expect(price.textContent).not.toContain('0원');
    const analysis = part(2, '형상 분석');
    expect(analysis.textContent).toContain('분석 실패');
    expect(analysis.textContent).toContain('파일을 해석하지 못함');
    expect(analysis.textContent).toContain('<b>x</b>');
    expect(analysis.querySelector('b')).toBeNull();
    expect(part(2, '제작 조건').textContent).toContain('내열 소재');
    expect(part(2, '제작 조건').textContent).toContain('미확정');
    expect(within(item(2)).getByText('미판정')).toBeTruthy();
  });

  it('분석 기록이 없는 품목은 없다고 알린다', () => {
    renderSelection(
      ready(richDetail({ items: [pricedItem({ analysis: null })] })),
    );
    expect(part(1, '형상 분석').textContent).toContain('분석 기록이 없어요.');
  });

  it('수동 단가는 원가 항목이 없다고 알리고 삭제된 원본을 경고한다', () => {
    renderSelection(ready(richDetail()));
    const price = part(3, '단가·원가');
    expect(price.textContent).toContain(
      '수동 단가라 원가 항목은 계산하지 않았어요.',
    );
    expect(price.textContent).toContain('운영자 수동 단가');
    expect(price.textContent).toContain('500,000원');
    const costs = within(price).getByRole('region', {
      name: '원가·마진 (운영자용)',
    });
    // 접힌 줄에서도 원가 항목이 없는 이유를 알 수 있다
    expect(costs.querySelector('summary')?.textContent).toContain(
      '수동 단가 · 원가 항목 없음',
    );
    const rows = costs.querySelector('dl')!;
    expect(rows.textContent).not.toContain('0원');
    expect(rows.textContent?.match(/없음/g)).toHaveLength(8);
    const file = part(3, '파일');
    expect(file.textContent).toContain('파일명 없음');
    expect(file.textContent).toContain('원본 파일이 삭제돼');
  });

  it('INVALID 파일을 삭제와 구분해 경고한다', () => {
    renderSelection(
      ready(
        richDetail({
          items: [
            pricedItem({
              file: { ...pricedItem().file, status: 'INVALID' },
            }),
          ],
        }),
      ),
    );
    const file = part(1, '파일');
    expect(file.textContent).toContain(
      '사용할 수 없는 파일이라 승인·조정할 수 없어요',
    );
    expect(file.textContent).not.toContain('원본 파일이 삭제돼');
  });

  it('AI 호출 기록을 보이고 응답 원문은 접어 두며 HTML을 실행하지 않는다', () => {
    renderSelection(ready(richDetail()));
    const calls = screen.getByRole('region', { name: 'AI 호출 기록' });
    expect(calls.textContent).toContain('AI 호출 기록');
    expect(calls.textContent).toContain('2건 · 확인 필요 1건');
    expect(calls.textContent).toContain('요청 해석');
    expect(calls.textContent).toContain('qwen-plus');
    expect(calls.textContent).toContain('interpret-v3');
    expect(calls.textContent).toContain('1라운드 · 2번째 시도');
    expect(calls.textContent).toContain('1830ms');
    expect(calls.textContent).toContain('형식 통과');
    expect(calls.textContent).toContain('DFM 설명');
    expect(calls.textContent).toContain('형식 불일치');
    expect(calls.textContent).toContain('응답 형식이 맞지 않습니다.');
    expect(calls.textContent).toContain('기록 없음');
    // 바깥(기록 전체)과 안쪽(응답 원문) 모두 접혀 있다
    const details = calls.querySelectorAll('details');
    expect(details).toHaveLength(2);
    expect(details[0].open).toBe(false);
    expect(details[1].open).toBe(false);
    expect(details[1].textContent).toContain('<img src=x onerror=alert(1)>');
    expect(calls.querySelector('img')).toBeNull();
  });

  it('AI 호출 오류가 없으면 건수만 보이고 확인 필요를 붙이지 않는다', () => {
    const [first] = richDetail().aiCalls;
    renderSelection(ready(richDetail({ aiCalls: [first] })));
    const calls = screen.getByRole('region', { name: 'AI 호출 기록' });
    expect(calls.querySelector('summary')?.textContent).toContain('1건');
    expect(calls.querySelector('summary')?.textContent).not.toContain(
      '확인 필요',
    );
  });

  it('AI 호출 기록이 없으면 없다고 알린다', () => {
    renderSelection(ready(richDetail({ aiCalls: [] })));
    const calls = screen.getByRole('region', { name: 'AI 호출 기록' });
    expect(calls.textContent).toContain('AI 호출 기록 · 0건');
    expect(calls.textContent).toContain('이 견적에는 AI 호출 기록이 없어요.');
  });

  it('품목이 없으면 안내하고 합계를 확정 전으로 보인다', () => {
    renderSelection(
      ready(
        richDetail({
          items: [],
          summary: {
            itemsTotal: null,
            total: null,
            vat: null,
            totalWithVat: null,
            leadTimeBusinessDays: null,
            dfmVerdict: null,
          },
        }),
      ),
    );
    expect(screen.getByText('품목 정보가 없어요.')).toBeTruthy();
    const totals = screen.getByRole('region', { name: '견적 합계' });
    expect(totals.textContent).toContain('검토 후 확정');
    expect(totals.textContent).toContain('미정');
    expect(totals.textContent).not.toContain('0원');
  });
});

describe('검토 상세: 처리 영역까지의 거리', () => {
  const check = (
    ruleCode: 'BUILD_VOLUME' | 'MIN_WALL' | 'OVERHANG',
    verdict: 'PASS' | 'WARN' | 'FAIL',
  ) => ({
    ruleCode,
    verdict,
    measured: 1,
    threshold: 2,
    explanation: null,
    explanationSource: 'DEFAULT' as const,
  });
  const dfmOf = (no: number) =>
    part(no, 'DFM 규칙별 결과').querySelector('details');

  it('원가·마진은 접어 두되 접힌 줄에서 원가와 마진율을 읽을 수 있다', () => {
    renderSelection(ready(richDetail()));
    const cost = part(1, '원가·마진 (운영자용)');
    expect(cost.querySelector('details')!.open).toBe(false);
    expect(cost.querySelector('summary')!.textContent).toContain(
      '원가 9,828원 · 마진율 35%',
    );
    // 접어 두어도 값은 문서 안에 있어 펼치면 바로 읽는다
    expect(cost.textContent).toContain('3,440원');
  });

  it('DFM은 경고·실패가 있으면 펼치고 모두 통과면 접는다', () => {
    renderSelection(
      ready(
        richDetail({
          items: [
            pricedItem({ itemNo: 1 }),
            pricedItem({
              itemNo: 2,
              dfm: { verdict: 'PASS', checks: [check('MIN_WALL', 'PASS')] },
            }),
            pricedItem({
              itemNo: 3,
              dfm: {
                verdict: 'FAIL',
                checks: [
                  check('BUILD_VOLUME', 'FAIL'),
                  check('OVERHANG', 'WARN'),
                ],
              },
            }),
          ],
        }),
      ),
    );
    expect(dfmOf(1)!.open).toBe(true);
    expect(dfmOf(2)!.open).toBe(false);
    expect(dfmOf(3)!.open).toBe(true);
    const hint = (no: number) =>
      part(no, 'DFM 규칙별 결과').querySelector('summary')!.textContent;
    expect(hint(1)).toContain('2개 규칙 · WARN 1');
    expect(hint(2)).toContain('1개 규칙');
    expect(hint(2)).not.toContain('WARN');
    expect(hint(3)).toContain('2개 규칙 · FAIL 1 · WARN 1');
  });

  it('유사 이력은 접어 두고 계수에서 뺀 건수를 접힌 줄에 보인다', () => {
    renderSelection(ready(richDetail()));
    const rag = part(1, '유사 이력 근거 · 2건');
    expect(rag.querySelector('details')!.open).toBe(false);
    expect(rag.querySelector('summary')!.textContent).toContain(
      '계수 제외 1건',
    );
  });

  it('접을 내용이 없는 영역은 접지 않고 이유만 보인다', () => {
    renderSelection(ready(richDetail()));
    // 품목 2: 판정하지 못했고 유사 이력도 없다
    expect(dfmOf(2)).toBeNull();
    expect(part(2, 'DFM 규칙별 결과').textContent).toContain(
      '판정하지 못한 품목이라',
    );
    expect(part(2, '유사 이력 근거 · 0건').querySelector('details')).toBeNull();
    // 품목 3: 유사 이력이 없다
    expect(part(3, '유사 이력 근거 · 0건').querySelector('details')).toBeNull();
  });

  it('처리 영역은 본문 뒤 패널 맨 아래에 고정되어 스크롤해도 보인다', () => {
    renderSelection(ready(richDetail()));
    // 고정은 처리 안내·결과를 함께 담는 바깥 묶음이 맡는다
    const bar = screen.getByRole('region', {
      name: '검토 처리',
    }).parentElement!;
    expect(bar.className).toContain('sticky');
    expect(bar.className).toContain('bottom-0');
    const calls = screen.getByRole('region', { name: 'AI 호출 기록' });
    expect(
      calls.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // 스크롤되는 본문 칸 밖, 상세의 마지막 칸이어야 아래쪽에 붙는다
    expect(bar.nextElementSibling).toBeNull();
    const content = bar.parentElement!.firstElementChild!;
    expect(content.contains(calls)).toBe(true);
    expect(content.contains(bar)).toBe(false);
  });

  it('이미 처리된 건에서도 같은 자리에서 처리할 수 없는 이유를 보인다', () => {
    renderSelection(ready(richDetail({ status: 'REJECTED' })));
    const bar = screen.getByRole('region', { name: '검토 처리' });
    expect(bar.parentElement!.className).toContain('sticky');
    expect(bar.textContent).toContain('이미 처리된 검토 건이라');
  });
});

describe('검토 상세: 조회 실패 안내', () => {
  const errorState = (
    kind: 'unauthorized' | 'forbidden' | 'notFound' | 'failed',
  ): ReviewResourceState<ReviewTaskDetail> => ({ status: 'error', kind });

  it('권한이 없으면(403) 다시 불러오기 없이 안내만 한다', () => {
    renderSelection(errorState('forbidden'));
    expect(screen.getByRole('alert').textContent).toContain(
      '이 화면을 볼 권한이 없어요',
    );
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('없는 건이면(404) 선택 해제로 목록에 돌아가게 한다', () => {
    const retry = vi.fn();
    renderSelection(errorState('notFound'), { retry });
    expect(screen.getByRole('alert').textContent).toContain(
      '검토 건을 찾을 수 없어요',
    );
    expect(
      screen.getByRole('link', { name: '선택 해제' }).getAttribute('href'),
    ).toBe('/backoffice/ops/reviews?status=OPEN');
    expect(screen.queryByRole('button', { name: '다시 불러오기' })).toBeNull();
  });

  it('로그인이 만료됐으면(401) 안내하고 다시 불러올 수 있다', () => {
    const retry = vi.fn();
    renderSelection(errorState('unauthorized'), { retry });
    expect(screen.getByRole('alert').textContent).toContain(
      '로그인이 만료됐어요',
    );
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('그 밖의 실패는 기본 문구와 다시 불러오기를 보인다', () => {
    const retry = vi.fn();
    renderSelection(errorState('failed'), { retry });
    expect(screen.getByRole('alert').textContent).toBe(
      '검토 상세를 불러오지 못했어요',
    );
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('다시 조회가 실패해 앞 내용을 유지하면 알리고 다시 확인할 수 있다', () => {
    const refresh = vi.fn();
    const view = renderSelection(ready(richDetail(), { stale: true }), {
      refresh,
    });
    expect(screen.getByRole('status').textContent).toContain(
      '최신 상태를 확인하지 못했어요',
    );
    // 앞서 받은 내용은 지우지 않는다
    expect(
      screen.getByRole('heading', { name: 'Q-20261102-RICH' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
    expect(refresh).toHaveBeenCalledTimes(1);
    view.rerender(
      <ReviewTaskSelection
        state={ready(richDetail(), { stale: true, refreshing: true })}
        retry={vi.fn()}
        refresh={refresh}
        clearHref="/backoffice/ops/reviews"
      />,
    );
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: '다시 확인' })
        .disabled,
    ).toBe(true);
  });
});

describe('검토 처리 진입 영역', () => {
  const handlers = () => ({
    onApprove: vi.fn(),
    onAdjust: vi.fn(),
    onReject: vi.fn(),
  });
  const button = (name: string) =>
    screen.getByRole<HTMLButtonElement>('button', { name });

  it('가격과 파일이 정상이면 세 처리 모두 누를 수 있고 핸들러를 부른다', () => {
    const on = handlers();
    render(
      <ReviewActions task={richDetail({ items: [pricedItem()] })} {...on} />,
    );
    for (const name of ['승인', '품목 조정', '반려']) {
      expect(button(name).disabled).toBe(false);
    }
    fireEvent.click(button('승인'));
    fireEvent.click(button('품목 조정'));
    fireEvent.click(button('반려'));
    expect(on.onApprove).toHaveBeenCalledTimes(1);
    expect(on.onAdjust).toHaveBeenCalledTimes(1);
    expect(on.onReject).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/아직 연결되지 않았어요/)).toBeNull();
  });

  it('가격 없는 품목이 있으면 승인만 막고 이유를 알린다', () => {
    render(
      <ReviewActions
        task={richDetail({ items: [pricedItem(), unpricedItem()] })}
        {...handlers()}
      />,
    );
    expect(button('승인').disabled).toBe(true);
    expect(button('품목 조정').disabled).toBe(false);
    expect(button('반려').disabled).toBe(false);
    expect(
      screen.getByText(
        '품목 2에 가격이 없어 승인할 수 없어요. 품목 조정에서 가격을 확정해주세요.',
      ),
    ).toBeTruthy();
  });

  it('원본이 삭제됐거나 INVALID인 품목이 있으면 반려만 누를 수 있다', () => {
    render(
      <ReviewActions
        task={richDetail({ items: [pricedItem(), manualDeletedItem()] })}
        {...handlers()}
      />,
    );
    expect(button('승인').disabled).toBe(true);
    expect(button('품목 조정').disabled).toBe(true);
    expect(button('반려').disabled).toBe(false);
    expect(
      screen.getByText(
        '품목 3의 파일을 쓸 수 없어 승인·조정할 수 없어요. 반려만 할 수 있어요.',
      ),
    ).toBeTruthy();
  });

  it('이미 처리된 건은 핸들러가 있어도 아무것도 누를 수 없다', () => {
    render(
      <ReviewActions
        task={richDetail({ status: 'APPROVED', items: [pricedItem()] })}
        {...handlers()}
      />,
    );
    for (const name of ['승인', '품목 조정', '반려']) {
      expect(button(name).disabled).toBe(true);
    }
    expect(
      screen.getByText('이미 처리된 검토 건이라 다시 처리할 수 없어요.'),
    ).toBeTruthy();
    expect(screen.queryByText(/아직 연결되지 않았어요/)).toBeNull();
  });

  it('핸들러가 없으면 누를 수 없고 연결 전임을 알린다', () => {
    render(<ReviewActions task={richDetail({ items: [pricedItem()] })} />);
    for (const name of ['승인', '품목 조정', '반려']) {
      expect(button(name).disabled).toBe(true);
    }
    expect(
      screen.getByText('승인·조정·반려 처리는 아직 연결되지 않았어요.'),
    ).toBeTruthy();
  });
});
