import { Body, Controller, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { OrderStatusService } from './order-status.service';
import { OrderCreationService } from './order-creation.service';

@Controller('orders')
export class OrdersController {
  constructor(
    private readonly status: OrderStatusService,
    private readonly creation: OrderCreationService,
  ) {}

  @Post()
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
