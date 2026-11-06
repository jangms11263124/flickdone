import { Body, Controller, Param, Post, Req, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { orderStatus } from '../db/schema';
import { ApiErrors, openApiSchema } from '../common/openapi';
import { orderStatusSchema } from './order-status.schema';
import { OrderStatusService } from './order-status.service';
import { OrderCreationService } from './order-creation.service';
import {
  orderCreatedResponseSchema,
  orderCreationSchema,
} from './order-creation.schema';

// 응답 형식 (order-status.service.ts가 돌려주는 본문)
export const statusEventResponseSchema = z.strictObject({
  seq: z.int(),
  fromStatus: z.enum(orderStatus.enumValues),
  toStatus: z.enum(orderStatus.enumValues),
  applied: z.boolean(),
  recordedAt: z.iso.datetime(),
  // DUPLICATE: 이미 그 상태, LATE: MES 보고가 마지막 적용 시각보다 이름 (둘 다 기록만)
  notAppliedReason: z.enum(['DUPLICATE', 'LATE']).optional(),
});
const replayedHeader = {
  'Idempotent-Replayed': {
    description:
      '같은 Idempotency-Key 재요청이면 true (처음 응답을 그대로 돌려줌)',
    schema: { type: 'string' as const },
  },
};

@ApiTags('주문')
@ApiBearerAuth()
@Controller('orders')
export class OrdersController {
  constructor(
    private readonly status: OrderStatusService,
    private readonly creation: OrderCreationService,
  ) {}

  @Post()
  @ApiBody({ schema: openApiSchema(orderCreationSchema) })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiResponse({
    status: 201,
    description: '확정 견적을 주문으로 생성. 같은 키 재요청은 최초 응답 재생',
    schema: openApiSchema(orderCreatedResponseSchema, 'output'),
    headers: replayedHeader,
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    401: 'LOGIN_REQUIRED · UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
    409: 'QUOTE_NOT_PURCHASABLE · QUOTE_REVISION_CHANGED · MINIMUM_ORDER_NOT_MET · FILE_NOT_READY · UNIT_CONVERSION_REQUIRED · IDEMPOTENCY_KEY_REUSED · IDEMPOTENCY_KEY_IN_PROGRESS',
    410: 'QUOTE_EXPIRED · FILE_DELETED',
    422: 'FILE_INVALID · DFM_WARN_NOT_ACKNOWLEDGED',
  })
  async createOrder(
    @Req() request: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.creation.create(request, body);
    response.status(result.status);
    if (result.replayed) response.setHeader('Idempotent-Replayed', 'true');
    return result.body;
  }

  @Post(':orderNo/status-events')
  @ApiBody({ schema: openApiSchema(orderStatusSchema) })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'MES(서비스 토큰)는 필수, 사람 사용자는 선택',
  })
  @ApiResponse({
    status: 201,
    description:
      '적용됨. 고객은 RECEIVED·REVIEWING → CANCELLED, 운영자는 검토·제작 진행·반려(사유 필수)·취소(출력 전)·재제작 되돌림(PRINTING·COMPLETED → QUEUED, 사유·fault 필수, itemNos 생략 = 전 품목, remakeChargeKrw는 CUSTOMER만). MES(서비스 토큰)는 PRINTING·COMPLETED(PRODUCTION_EVENT_WRITE)·SHIPPED(SHIPMENT_WRITE)만, occurredAt 필수, 제작 대기가 된 적 있는 주문만',
    schema: openApiSchema(statusEventResponseSchema, 'output'),
    headers: replayedHeader,
  })
  @ApiResponse({
    status: 200,
    description:
      '기록만 (applied: false). DUPLICATE = 이미 그 상태, LATE = MES 보고가 마지막 적용 시각보다 이름(상태 유지, 출력하지 않음)',
    schema: openApiSchema(statusEventResponseSchema, 'output'),
    headers: replayedHeader,
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED (반려·되돌림 사유, 되돌림 귀책 없음, 이 주문이 아닌 itemNos 포함, MES occurredAt 없음·5분 넘게 미래) · IDEMPOTENCY_KEY_REQUIRED (MES)',
    401: 'LOGIN_REQUIRED · UNAUTHORIZED (폐기·모르는 서비스 토큰 포함)',
    403: 'FORBIDDEN (고객이 CANCELLED 외 요청, MES가 범위 밖 상태·권한 범위 없음)',
    404: 'NOT_FOUND (고객은 내 주문만, MES는 제작 대기가 된 적 있는 주문만)',
    409: 'PAYMENT_REQUIRED · INVALID_STATUS_TRANSITION · IDEMPOTENCY_KEY_REUSED · IDEMPOTENCY_KEY_IN_PROGRESS',
  })
  async changeStatus(
    @Req() request: Request,
    @Param('orderNo') orderNo: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.status.change(request, orderNo, body);
    response.status(result.status);
    if (result.replayed) response.setHeader('Idempotent-Replayed', 'true');
    return result.body;
  }
}
