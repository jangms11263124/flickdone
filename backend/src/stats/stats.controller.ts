import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, RequireRoles, type AuthUser } from '../auth/auth.guard';
import { ApiErrors, openApiSchema } from '../common/openapi';
import { ZodBody } from '../common/validation';
import { StatsAskService } from './stats-ask.service';
import {
  statsAskResponseSchema,
  statsAskSchema,
  type StatsAskCommand,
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
  constructor(
    private readonly stats: StatsService,
    private readonly asks: StatsAskService,
  ) {}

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

  @Post('ask')
  @HttpCode(200)
  @RequireRoles('OPERATOR', 'ADMIN')
  @ApiOperation({
    summary: '자연어 통계 조회 (P2)',
    description:
      '질문을 모델이 SQL 한 문장으로 바꾸고, 읽기 전용 계정으로 stats 스키마 뷰(orders·order_items·quotes·revenue)만 조회한다. 3초·200행·행 64KB 제한, 모든 호출은 AI 호출 기록에 남는다',
  })
  @ApiBody({ schema: openApiSchema(statsAskSchema) })
  @ApiOkResponse({ schema: openApiSchema(statsAskResponseSchema, 'output') })
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    401: 'LOGIN_REQUIRED · UNAUTHORIZED',
    403: 'FORBIDDEN',
    422: 'STATS_QUESTION_UNSUPPORTED (details.reason: 모델이 쓴 이유) · STATS_QUERY_REJECTED (details.reason: LENGTH · NOT_SELECT · MULTIPLE_OR_COMMENT · UNBALANCED · UNSUPPORTED_QUOTING) · STATS_QUERY_FAILED (details.reason: PERMISSION · TIMEOUT · TOO_LARGE · INVALID)',
    429: 'RATE_LIMITED',
    503: 'STATS_ASK_UNAVAILABLE (details.reason: NOT_CONFIGURED · MODEL_FAILED · MODEL_TIMEOUT · DB_UNAVAILABLE)',
  })
  ask(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBody(statsAskSchema)) body: StatsAskCommand,
  ) {
    return this.asks.ask(user, body);
  }
}
