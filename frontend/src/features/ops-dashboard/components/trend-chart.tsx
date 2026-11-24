'use client';

import { useEffect, useRef, useState } from 'react';
import { formatCount, formatMoney } from '@/lib/format';
import type { StatsTimeseries } from '../api/stats-api';
import {
  METRIC_LABEL,
  GRANULARITY_LABEL,
  formatAxisDate,
  formatAxisValue,
  formatPointDate,
  niceTicks,
  tickIndexes,
  trendFigures,
  type TrendGranularity,
} from '../utils/stats-trend';

const HEIGHT = 260;
const MARGIN = { top: 12, right: 12, bottom: 28, left: 52 };
/** 폭을 잴 수 없을 때(처음 그릴 때 · 시험 환경) 쓰는 폭 */
const FALLBACK_WIDTH = 640;
const LABEL_SPACE = 64;
/** 값 표의 첫 열 제목 */
const DATE_COLUMN_LABEL: Record<TrendGranularity, string> = {
  DAY: '날짜',
  WEEK: '주 시작일',
  MONTH: '월',
};

/** 막대 색. 음수는 빨강, 마우스를 올린 구간은 진하게 */
function barClassName(value: number, hovered: boolean) {
  if (value < 0) return 'fill-danger';
  return hovered ? 'fill-primary-hover' : 'fill-primary';
}

/** 가로축 날짜 글자 정렬. 막대가 둘 이상이면 처음은 왼쪽, 끝은 오른쪽에 맞춰 차트 밖으로 넘치지 않게 한다 */
function labelAnchor(index: number, count: number) {
  if (count > 1 && index === 0) return 'start';
  if (count > 1 && index === count - 1) return 'end';
  return 'middle';
}

/** 요소의 가로 폭. 처음에는 FALLBACK_WIDTH이고 ResizeObserver가 있으면 실제 폭을 따른다 */
function useElementWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(FALLBACK_WIDTH);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.floor(entry.contentRect.width);
      if (next > 0) setWidth(next);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

export const formatTrendValue = (
  value: number,
  metric: StatsTimeseries['metric'],
) => (metric === 'ORDERS' ? formatCount(value) : formatMoney(value));

/**
 * 구간별 막대 차트(SVG, 외부 차트 라이브러리 없음. docs/library-comparison.md).
 * 세로축은 0을 포함하고(음수 순매출은 0 아래로 빨간 막대), 가로축은 구간 시작일이다.
 * 막대는 많아서 하나씩 포커스를 두지 않는다. 눈으로는 마우스를 올리면 말풍선, 화면 읽기 · 키보드는 "값 표로 보기"로 같은 값을 읽는다
 */
export function TrendChart({ data }: Readonly<{ data: StatsTimeseries }>) {
  const { metric, granularity, points } = data;
  const { ref, width } = useElementWidth();
  const [hover, setHover] = useState<number | null>(null);

  const figures = trendFigures(points);
  const innerWidth = Math.max(1, width - MARGIN.left - MARGIN.right);
  const innerHeight = HEIGHT - MARGIN.top - MARGIN.bottom;
  const ticks = niceTicks(figures.min, figures.max);
  const low = ticks[0];
  // niceTicks는 눈금을 늘 두 개 이상 돌려준다
  const high = ticks.at(-1) ?? low;
  const y = (value: number) =>
    MARGIN.top + innerHeight - ((value - low) / (high - low)) * innerHeight;
  const band = innerWidth / points.length;
  // 막대가 빽빽하면 틈 없이 붙이고, 넉넉하면 70%만 채운다
  const barWidth = band < 4 ? Math.max(band, 1) : band * 0.7;
  const withYear =
    points[0]?.start.slice(0, 4) !== points.at(-1)?.start.slice(0, 4);
  const labelAt = new Set(
    tickIndexes(points.length, Math.floor(innerWidth / LABEL_SPACE)),
  );
  const unit = metric === 'ORDERS' ? '건' : '원, 부가세 제외';
  const description = `${GRANULARITY_LABEL[granularity]}별 ${METRIC_LABEL[metric]} 추이, ${data.from}부터 ${data.to}까지. 합계 ${formatTrendValue(figures.total, metric)}${
    figures.peakStart
      ? `, 가장 큰 구간 ${formatPointDate(figures.peakStart, granularity)} ${formatTrendValue(figures.max, metric)}`
      : ''
  }.`;
  const hovered = hover === null ? undefined : points[hover];

  return (
    <div className="grid gap-3">
      <p className="text-caption text-muted-foreground">단위: {unit}</p>
      <div ref={ref} className="relative">
        <svg
          role="img"
          aria-label={description}
          width={width}
          height={HEIGHT}
          viewBox={`0 0 ${width} ${HEIGHT}`}
          className="block max-w-full overflow-visible"
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line
                x1={MARGIN.left}
                x2={width - MARGIN.right}
                y1={y(tick)}
                y2={y(tick)}
                className={tick === 0 ? 'stroke-input' : 'stroke-border'}
              />
              <text
                x={MARGIN.left - 8}
                y={y(tick)}
                textAnchor="end"
                dominantBaseline="middle"
                className="fill-muted-foreground text-caption tabular-nums"
              >
                {formatAxisValue(tick, metric)}
              </text>
            </g>
          ))}
          {points.map((point, index) => {
            const x = MARGIN.left + band * index + (band - barWidth) / 2;
            const top = y(Math.max(point.value, 0));
            const bottom = y(Math.min(point.value, 0));
            return (
              <rect
                key={point.start}
                data-testid="trend-bar"
                x={x}
                y={top}
                width={barWidth}
                height={Math.max(bottom - top, point.value === 0 ? 0 : 1)}
                className={barClassName(point.value, index === hover)}
              />
            );
          })}
          {points.map((point, index) =>
            labelAt.has(index) ? (
              <text
                key={point.start}
                x={MARGIN.left + band * index + band / 2}
                y={HEIGHT - 8}
                textAnchor={labelAnchor(index, points.length)}
                className="fill-muted-foreground text-caption tabular-nums"
              >
                {formatAxisDate(point.start, granularity, withYear)}
              </text>
            ) : null,
          )}
          {/* 마우스 위치를 구간으로 바꾸는 투명한 덮개. 키보드 · 화면 읽기에는 보이지 않는다 */}
          <rect
            aria-hidden="true"
            data-testid="trend-hover"
            x={MARGIN.left}
            y={MARGIN.top}
            width={innerWidth}
            height={innerHeight}
            fill="transparent"
            onPointerMove={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              const index = Math.floor(
                ((event.clientX - box.left) / box.width) * points.length,
              );
              setHover(Math.min(points.length - 1, Math.max(0, index)));
            }}
            onPointerLeave={() => setHover(null)}
          />
        </svg>
        {hovered && hover !== null && (
          <div
            data-testid="trend-tooltip"
            className="pointer-events-none absolute top-0 rounded-field border border-border bg-card px-3 py-2 text-caption shadow-sm"
            style={{
              left: Math.min(
                Math.max(MARGIN.left + band * hover + band / 2, 70),
                width - 70,
              ),
              transform: 'translateX(-50%)',
            }}
          >
            <p className="text-muted-foreground">
              {formatPointDate(hovered.start, granularity)}
            </p>
            <p className="font-semibold tabular-nums">
              {formatTrendValue(hovered.value, metric)}
            </p>
          </div>
        )}
      </div>
      <p className="text-caption text-muted-foreground">
        첫 구간과 끝 구간은 조회 기간 안의 값만 더해요.
      </p>
      <details className="text-label">
        <summary className="min-h-11 cursor-pointer py-3 text-muted-foreground">
          값 표로 보기
        </summary>
        {/* 스크롤되는 상자는 키보드로도 닿아야 한다(최대 366행). 운영 주문 표 상자와 같은 region · 이름 · tabIndex */}
        <section
          tabIndex={0} // NOSONAR: 스크롤되는 값 표 상자(최대 366행)는 키보드로도 포커스를 받아야 한다
          aria-label={`${GRANULARITY_LABEL[granularity]}별 ${METRIC_LABEL[metric]} 값 표`}
          className="max-h-64 overflow-auto rounded-card border border-border"
        >
          <table className="w-full text-left">
            <caption className="sr-only">{description}</caption>
            <thead className="sticky top-0 border-b border-border bg-secondary text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-2 font-medium">
                  {DATE_COLUMN_LABEL[granularity]}
                </th>
                <th scope="col" className="px-4 py-2 text-right font-medium">
                  {METRIC_LABEL[metric]}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {points.map((point) => (
                <tr key={point.start}>
                  <th
                    scope="row"
                    className="px-4 py-2 font-normal tabular-nums"
                  >
                    {formatPointDate(point.start, granularity)}
                  </th>
                  <td className="px-4 py-2 text-right tabular-nums">
                    {formatTrendValue(point.value, metric)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </details>
    </div>
  );
}
