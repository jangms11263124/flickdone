import { Module, type DynamicModule } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import {
  AccessTokenOrderAuthentication,
  OrderAuthentication,
  UnconfiguredOrderAuthentication,
} from './order-authentication';
import { OrderStatusService } from './order-status.service';
import { OrderCreationService } from './order-creation.service';
import { OrdersController } from './orders.controller';
import { OrderPaymentService } from './order-payment.service';
import { OrderPaymentsController } from './order-payments.controller';
import { OrderPaymentHistoryService } from './order-payment-history.service';
import { OrderQueriesController } from './order-queries.controller';
import { OrderQueryService } from './order-query.service';
import { OrderRefundService } from './order-refund.service';

@Module({
  controllers: [
    OrdersController,
    OrderPaymentsController,
    OrderQueriesController,
  ],
  providers: [
    OrderStatusService,
    OrderCreationService,
    OrderPaymentService,
    OrderPaymentHistoryService,
    OrderRefundService,
    OrderQueryService,
    { provide: OrderAuthentication, useClass: UnconfiguredOrderAuthentication },
  ],
})
export class OrdersModule {
  /**
   * 앱 구성: 주문 요청자를 실제 로그인(access token)으로 확인한다.
   * `OrdersModule` 그대로 import하면 인증이 연결되지 않아 모든 요청이 401 (테스트가 인증을 바꿔 끼울 때 씀)
   */
  static withAuth(): DynamicModule {
    return {
      module: OrdersModule,
      imports: [AuthModule],
      providers: [
        {
          provide: OrderAuthentication,
          useClass: AccessTokenOrderAuthentication,
        },
      ],
    };
  }
}
