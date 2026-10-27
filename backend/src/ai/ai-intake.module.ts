import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { IntakeAuthentication } from './intake-authentication';
import { AiIntakeService } from './intake.service';
import { IntakeProvider } from './intake.types';
import { QwenIntakeProvider } from './qwen-intake.provider';
import { QuoteIntakeController } from './quote-intake.controller';
import { QuoteIntakeService } from './quote-intake.service';

@Module({
  imports: [AuthModule],
  controllers: [QuoteIntakeController],
  providers: [
    IntakeAuthentication,
    AiIntakeService,
    QuoteIntakeService,
    { provide: IntakeProvider, useClass: QwenIntakeProvider },
  ],
  exports: [AiIntakeService, IntakeAuthentication, QuoteIntakeService],
})
export class AiIntakeModule {}
