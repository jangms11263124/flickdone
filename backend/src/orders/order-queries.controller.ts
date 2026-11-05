import {
  Controller,
  Get,
  Header,
  Param,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { ApiErrors, openApiSchema } from '../common/openapi';
import { orderStatus, paymentStatus } from '../db/schema';
import { OrderQueryService } from './order-query.service';
import {
  orderDetailResponseSchema,
  orderEventsResponseSchema,
  orderListResponseSchema,
  productionFileResponseSchema,
} from './order-query.schema';

@ApiTags('주문')
@ApiBearerAuth()
@Controller('orders')
export class OrderQueriesController {
  constructor(private readonly queries: OrderQueryService) {}

  @Get()
  @ApiQuery({
    name: 'page',
    required: false,
    schema: { type: 'integer', minimum: 1, default: 1 },
  })
  @ApiQuery({
    name: 'size',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: [...orderStatus.enumValues, 'ALL'],
    description:
      '직원 기본: RECEIVED·REVIEWING·QUEUED·PRINTING·COMPLETED. 고객/MES 기본: 전체. ALL로 상태 조건 해제',
  })
  @ApiQuery({
    name: 'paymentStatus',
    required: false,
    enum: paymentStatus.enumValues,
    description: '회원 전용. MES 요청은 403',
  })
  @ApiQuery({
    name: 'from',
    required: false,
    schema: { type: 'string', format: 'date' },
    description: '주문 생성일, 한국 시간 시작일 포함. 단독 지정 가능',
  })
  @ApiQuery({
    name: 'to',
    required: false,
    schema: { type: 'string', format: 'date' },
    description: '주문 생성일, 한국 시간 종료일 하루 전체 포함. 단독 지정 가능',
  })
  @ApiQuery({
    name: 'q',
    required: false,
    schema: { type: 'string', maxLength: 128 },
    description:
      '주문·품목 번호의 대소문자 무시 부분 검색. 공백 제거, 빈 값은 검색 안 함. %·_도 문자 그대로',
  })
  @ApiQuery({
    name: 'email',
    required: false,
    schema: { type: 'string', minLength: 1, maxLength: 255 },
    description:
      '직원 전용 고객 이메일 접두어 검색(예: a→ap→appr). 앞뒤 공백 제거·소문자 변환 후 해당 문자열로 시작하는 이메일을 찾음. 완성된 이메일이 아니어도 가능. %·_·!도 문자 그대로 검색. 고객/MES는 403, 빈 값·내부 공백·255자 초과는 400. 상태·납기 등 다른 필터 유지',
  })
  @ApiQuery({
    name: 'due',
    required: false,
    enum: ['UPCOMING', 'OVERDUE', 'UNSPECIFIED', 'ALL'],
    description:
      '직원 기본 UPCOMING(한국 날짜 오늘·이후 + 미입력), 고객/MES 기본 ALL. OVERDUE는 오늘 전, UNSPECIFIED는 미입력. 직원은 희망 납기순·미입력 마지막·동일 납기는 먼저 접수순, 고객/MES는 최신 주문순',
  })
  @ApiResponse({
    status: 200,
    description:
      '고객 본인/직원 전체/MES 제작 대기 진입 이력 있는 주문. 목록은 요약만, 개인정보 없음',
    schema: openApiSchema(orderListResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    401: 'LOGIN_REQUIRED · UNAUTHORIZED',
    403: 'FORBIDDEN',
  })
  list(@Req() request: Request, @Query() query: unknown) {
    return this.queries.list(request, query);
  }

  @Get(':orderNo')
  @ApiResponse({
    status: 200,
    description:
      '품목은 구매한 제작 지시 스냅샷. 고객정보는 직원 상세에만 포함. MES는 제작 지시만 제공하며 가격·고객·내부 식별자 제외',
    schema: openApiSchema(orderDetailResponseSchema, 'output'),
  })
  @ApiErrors({
    401: 'LOGIN_REQUIRED · UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
  })
  detail(@Req() request: Request, @Param('orderNo') orderNo: string) {
    return this.queries.detail(request, orderNo);
  }

  @Get(':orderNo/pdf')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: '주문서 PDF (P1). 고객 본인·운영자·관리자, 모든 상태',
    description:
      '품목별 단가·수량 할인·후공정비·품목 합계와 공급가·부가세·합계(청구 금액). 고객정보·원가·마진은 넣지 않는다',
  })
  @ApiResponse({
    status: 200,
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiErrors({
    401: 'LOGIN_REQUIRED · UNAUTHORIZED (외부 시스템 토큰 포함)',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
  })
  async pdf(@Req() request: Request, @Param('orderNo') orderNo: string) {
    const { fileName, body } = await this.queries.pdf(request, orderNo);
    return new StreamableFile(body, {
      type: 'application/pdf',
      disposition: `attachment; filename="${fileName}"`,
    });
  }

  @Get(':orderNo/status-events')
  @ApiQuery({
    name: 'page',
    required: false,
    schema: { type: 'integer', minimum: 1, default: 1 },
  })
  @ApiQuery({
    name: 'size',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
  })
  @ApiResponse({
    status: 200,
    description:
      'seq 오름차순, 미반영 이력도 포함. MES에는 최초 적용 QUEUED 이후만 제공하고 사유·귀책·작업자 식별자 제외',
    schema: openApiSchema(orderEventsResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    401: 'LOGIN_REQUIRED · UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
  })
  events(
    @Req() request: Request,
    @Param('orderNo') orderNo: string,
    @Query() query: unknown,
  ) {
    return this.queries.events(request, orderNo, query);
  }

  @Get(':orderNo/items/:itemNo/production-file')
  @ApiResponse({
    status: 200,
    description:
      '직원·MES 전용. 5분짜리 서명 GET URL. mm 출력용 파일, 없으면 단위가 MM인 원본. 내려받는 이름은 품목 번호. QUEUED·PRINTING·COMPLETED 주문만',
    schema: openApiSchema(productionFileResponseSchema, 'output'),
  })
  @ApiErrors({
    401: 'LOGIN_REQUIRED · UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
    409: 'ORDER_NOT_IN_PRODUCTION (details.orderStatus) · UNIT_CONVERSION_REQUIRED',
    410: 'FILE_DELETED',
    503: 'STORAGE_UNAVAILABLE',
  })
  productionFile(
    @Req() request: Request,
    @Param('orderNo') orderNo: string,
    @Param('itemNo') itemNo: string,
  ) {
    return this.queries.productionFile(request, orderNo, itemNo);
  }
}
