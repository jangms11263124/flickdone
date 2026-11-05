import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { StorageModule } from '../storage/storage.module';
import { IntakeAuthentication } from './intake-authentication';
import { AiIntakeService } from './intake.service';
import { IntakeProvider } from './intake.types';
import { QwenIntakeProvider } from './qwen-intake.provider';
import {
  OrderReorderController,
  QuoteIntakeController,
} from './quote-intake.controller';
import { QuoteIntakeService } from './quote-intake.service';
import { SpecReaderService } from './spec-reader.service';
import { QwenSpecTranscriber, SpecTranscriber } from './spec-transcriber';

@Module({
  imports: [AuthModule, StorageModule],
  controllers: [QuoteIntakeController, OrderReorderController],
  providers: [
    IntakeAuthentication,
    AiIntakeService,
    QuoteIntakeService,
    { provide: IntakeProvider, useClass: QwenIntakeProvider },
    SpecReaderService,
    { provide: SpecTranscriber, useClass: QwenSpecTranscriber },
  ],
  exports: [AiIntakeService, IntakeAuthentication, QuoteIntakeService],
})
export class AiIntakeModule {}
