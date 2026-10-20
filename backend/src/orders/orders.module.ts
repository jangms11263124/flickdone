import { Module } from '@nestjs/common';
import {
  OrderAuthentication,
  UnconfiguredOrderAuthentication,
} from './order-authentication';
import { OrderStatusService } from './order-status.service';
import { OrdersController } from './orders.controller';

@Module({
  controllers: [OrdersController],
  providers: [
    OrderStatusService,
    { provide: OrderAuthentication, useClass: UnconfiguredOrderAuthentication },
  ],
})
export class OrdersModule {}
