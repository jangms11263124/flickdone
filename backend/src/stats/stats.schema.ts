import { z } from 'zod';
import { orderStatus } from '../db/schema';

/** 통계 API 요청·응답 (docs/api.md 9장). 날짜는 KST 달력의 YYYY-MM-DD, 양 끝 포함 */
const date = z.iso
  .date()
  .refine((d) => d >= '2000-01-01', '2000-01-01 이후여야 함');
const count = z.int().min(0);
const krw = z.int();

export const statsSummaryQuerySchema = z.object({
  from: date.optional().describe('기본: to가 속한 달 1일'),
  to: date.optional().describe('기본: 오늘'),
});
export const statsTimeseriesQuerySchema = z.object({
  metric: z.enum(['ORDERS', 'REVENUE']),
  granularity: z.enum(['DAY', 'WEEK', 'MONTH']).default('DAY'),
  from: date.optional().describe('기본: to까지 구간 30개(일)·12개(주·월)'),
  to: date.optional().describe('기본: 오늘'),
});

type Status = (typeof orderStatus.enumValues)[number];
const statusCounts = z
  .strictObject(
    Object.fromEntries(orderStatus.enumValues.map((s) => [s, count])) as Record<
      Status,
      typeof count
    >,
  )
  .describe('지금 상태별 주문 수 (기간과 상관없음)');

export const statsSummaryResponseSchema = z.strictObject({
  from: z.iso.date(),
  to: z.iso.date(),
  statusCounts,
  orderCount: count.describe('기간 안에 접수된 주문 수 (취소·반려 포함)'),
  revenue: z
    .strictObject({
      orderKrw: krw.describe('결제 확인된 주문의 공급가 합 (결제일 기준)'),
      remakeKrw: krw.describe('입금 확인된 재제작 추가 청구 공급가 합'),
      refundKrw: krw.describe('환불 완료된 주문의 공급가 합 (환불일 기준)'),
      netKrw: krw.describe('orderKrw + remakeKrw − refundKrw'),
    })
    .describe('매출, 부가세 제외'),
});
export const statsTimeseriesResponseSchema = z.strictObject({
  metric: z.enum(['ORDERS', 'REVENUE']),
  granularity: z.enum(['DAY', 'WEEK', 'MONTH']),
  from: z.iso.date(),
  to: z.iso.date(),
  points: z
    .array(
      z.strictObject({
        start: z.iso.date().describe('구간 시작일 (주는 월요일, 월은 1일)'),
        value: krw.describe(
          '주문 수 또는 순매출(원). 첫·끝 구간은 from~to 안만',
        ),
      }),
    )
    .describe('빈 구간도 0으로, 오래된 순'),
});

export type StatsSummaryQuery = z.infer<typeof statsSummaryQuerySchema>;
export type StatsTimeseriesQuery = z.infer<typeof statsTimeseriesQuerySchema>;
export type StatsSummary = z.infer<typeof statsSummaryResponseSchema>;
export type StatsTimeseries = z.infer<typeof statsTimeseriesResponseSchema>;

/** POST /admin/stats/ask (P2, S15P31D110-197) */
export const statsAskSchema = z.strictObject({
  question: z.string().trim().min(1).max(500).describe('통계 질문 (한국어)'),
});
export const statsAskResponseSchema = z.strictObject({
  question: z.string(),
  sql: z.string().describe('실행한 SQL (stats 스키마 뷰만, 읽기 전용 계정)'),
  columns: z.array(z.string()),
  rows: z
    .array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])))
    .describe('최대 200행. 날짜·시각·배열은 DB 글자 그대로(시각은 KST)'),
  truncated: z.boolean().describe('200행에서 잘렸으면 true'),
});
export type StatsAskCommand = z.infer<typeof statsAskSchema>;
export type StatsAskResponse = z.infer<typeof statsAskResponseSchema>;
