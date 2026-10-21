import { Body, Controller, Param, Post, Req, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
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

@ApiTags('주문 결제')
@ApiBearerAuth()
@Controller('orders/:orderNo/payments')
export class OrderPaymentsController {
  constructor(private readonly payments: OrderPaymentService) {}

  @Post('confirm')
  @ApiBody({
    description: '운영자가 확인한 주문 대금. 현재 purpose ORDER만 구현',
    schema: openApiSchema(orderPaymentSchema),
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiResponse({
    status: 201,
    description: '결제 확인 기록. 주문 상태는 유지하고 결제 상태만 PAID로 변경',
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
