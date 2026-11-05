import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { RequireRoles } from '../auth/auth.guard';
import { ApiErrors, openApiSchema } from '../common/openapi';
import { ZodBody } from '../common/validation';
import {
  statsSummaryQuerySchema,
  statsSummaryResponseSchema,
  statsTimeseriesQuerySchema,
  statsTimeseriesResponseSchema,
  type StatsSummaryQuery,
  type StatsTimeseriesQuery,
} from './stats.schema';
import { StatsService } from './stats.service';

const errors = ApiErrors({
  400: 'VALIDATION_FAILED (날짜 형식, from > to, 추이 구간 366개 초과)',
  401: 'LOGIN_REQUIRED · UNAUTHORIZED',
  403: 'FORBIDDEN',
});
const from = ApiQuery({
  name: 'from',
  required: false,
  type: String,
  example: '2026-11-01',
});
const to = ApiQuery({
  name: 'to',
  required: false,
  type: String,
  example: '2026-11-30',
  description: 'KST 날짜, 포함. 기본 오늘',
});

/** 주문 현황판·통계 (F4-05, docs/api.md 9장). 매출은 공급가(부가세 제외) */
@ApiTags('통계')
@ApiBearerAuth()
@Controller('admin/stats')
export class StatsController {
  constructor(private readonly stats: StatsService) {}

  @Get('summary')
  @RequireRoles('OPERATOR', 'ADMIN')
  @from
  @to
  @ApiOkResponse({
    description:
      '지금 상태별 주문 수 + 기간(기본 이번 달) 접수 건수·매출 (결제일·환불일 기준)',
    schema: openApiSchema(statsSummaryResponseSchema, 'output'),
  })
  @errors
  summary(
    @Query(new ZodBody(statsSummaryQuerySchema)) query: StatsSummaryQuery,
  ) {
    return this.stats.summary(query);
  }

  @Get('timeseries')
  @RequireRoles('OPERATOR', 'ADMIN')
  @ApiQuery({ name: 'metric', enum: ['ORDERS', 'REVENUE'] })
  @ApiQuery({
    name: 'granularity',
    required: false,
    enum: ['DAY', 'WEEK', 'MONTH'],
    description: '기본 DAY',
  })
  @from
  @to
  @ApiOkResponse({
    description:
      '일·주(월요일 시작)·월 구간별 접수 건수 또는 순매출. 빈 구간은 0, 요약과 같은 기준',
    schema: openApiSchema(statsTimeseriesResponseSchema, 'output'),
  })
  @errors
  timeseries(
    @Query(new ZodBody(statsTimeseriesQuerySchema))
    query: StatsTimeseriesQuery,
  ) {
    return this.stats.timeseries(query);
  }
}
