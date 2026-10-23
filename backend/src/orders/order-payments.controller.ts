import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ApiErrors, openApiSchema } from '../common/openapi';
import {
  orderPaymentResponseSchema,
  orderPaymentSchema,
} from './order-payment.schema';
import { OrderPaymentService } from './order-payment.service';
import { OrderPaymentHistoryService } from './order-payment-history.service';
import { orderPaymentHistoryResponseSchema } from './order-payment-history.schema';
import { OrderRefundService } from './order-refund.service';
import {
  orderRefundResponseSchema,
  orderRefundSchema,
} from './order-refund.schema';

@ApiTags('주문 결제')
@ApiBearerAuth()
@Controller('orders/:orderNo/payments')
export class OrderPaymentsController {
  constructor(
    private readonly payments: OrderPaymentService,
    private readonly history: OrderPaymentHistoryService,
    private readonly refunds: OrderRefundService,
  ) {}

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
  @ApiResponse({
    status: 200,
    description:
      '결제·환불 발생 시각 최신순. 같은 시각은 기록 시각·내부 ID 순. memo는 운영자·관리자에게만 제공',
    schema: openApiSchema(orderPaymentHistoryResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    401: 'LOGIN_REQUIRED · UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
  })
  list(
    @Req() request: Request,
    @Param('orderNo') orderNo: string,
    @Query() query: unknown,
  ) {
    return this.history.list(request, orderNo, query);
  }

  @Post('refund-complete')
  @ApiBody({
    description:
      '외부에서 완료한 전액 환불 기록. 환불 대기 주문의 실제 결제 금액과 같아야 함',
    schema: openApiSchema(orderRefundSchema),
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiResponse({
    status: 201,
    description: '환불 기록·REFUNDED·알림 대기를 함께 저장. 주문 상태는 유지',
    schema: openApiSchema(orderRefundResponseSchema, 'output'),
    headers: {
      'Idempotent-Replayed': {
        description: '같은 키·요청의 최초 성공 응답을 재생하면 true',
        schema: { type: 'string' },
      },
    },
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED · PAYMENT_AMOUNT_MISMATCH',
    401: 'LOGIN_REQUIRED · UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
    409: 'REFUND_NOT_PENDING · IDEMPOTENCY_KEY_REUSED · IDEMPOTENCY_KEY_IN_PROGRESS',
  })
  async completeRefund(
    @Req() request: Request,
    @Param('orderNo') orderNo: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.refunds.complete(request, orderNo, body);
    response.status(result.status);
    if (result.replayed) response.setHeader('Idempotent-Replayed', 'true');
    return result.body;
  }

  @Post('confirm')
  @ApiBody({
    description:
      '운영자가 확인한 입금. purpose ORDER = 주문 대금(chargeAmount), REMAKE = 미납 재제작 추가 청구(공급가 + 부가세)',
    schema: openApiSchema(orderPaymentSchema),
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiResponse({
    status: 201,
    description:
      '결제 확인 기록. 주문 상태는 유지. ORDER는 결제 상태를 PAID로 바꾸고, REMAKE는 결제 상태를 바꾸지 않고 다음 PRINTING을 허용',
    schema: openApiSchema(orderPaymentResponseSchema, 'output'),
    headers: {
      'Idempotent-Replayed': {
        description: '같은 키·요청의 최초 성공 응답을 재생하면 true',
        schema: { type: 'string' },
      },
    },
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED · PAYMENT_AMOUNT_MISMATCH',
    401: 'LOGIN_REQUIRED · UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
    409: 'PAYMENT_ALREADY_CONFIRMED · INVALID_STATUS_TRANSITION · IDEMPOTENCY_KEY_REUSED · IDEMPOTENCY_KEY_IN_PROGRESS',
  })
  async confirm(
    @Req() request: Request,
    @Param('orderNo') orderNo: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.payments.confirm(request, orderNo, body);
    response.status(result.status);
    if (result.replayed) response.setHeader('Idempotent-Replayed', 'true');
    return result.body;
  }
}
