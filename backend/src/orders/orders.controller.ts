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
import { orderStatusSchema } from './order-status.schema';
import { OrderStatusService } from './order-status.service';

@ApiTags('주문')
@ApiBearerAuth()
@Controller('orders')
export class OrdersController {
  constructor(private readonly status: OrderStatusService) {}

  @Post(':orderNo/status-events')
  @ApiBody({ schema: openApiSchema(orderStatusSchema) })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiResponse({
    status: 201,
    description: '적용됨. 이미 그 상태면 200 + applied: false (DUPLICATE)',
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED · IDEMPOTENCY_KEY_REQUIRED',
    401: 'LOGIN_REQUIRED · UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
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
