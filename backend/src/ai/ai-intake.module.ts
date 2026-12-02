import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { StorageModule } from '../storage/storage.module';
import { IntakeAuthentication } from './intake-authentication';
import { AiIntakeService } from './intake.service';
import { IntakeProvider } from './intake.types';
import { KeywordJudge } from './keyword-context';
import { QwenKeywordJudge } from './qwen-keyword-judge.provider';
import { QwenIntakeProvider } from './qwen-intake.provider';
import {
  OrderReorderController,
  QuoteIntakeController,
} from './quote-intake.controller';
import { QuoteIntakeService } from './quote-intake.service';
import { SpecParserService } from './spec-parser.service';
import { SpecReaderService } from './spec-reader.service';
import { PopplerSpecTextExtractor, SpecTextExtractor } from './spec-text';
import { QwenSpecTranscriber, SpecTranscriber } from './spec-transcriber';

@Module({
  imports: [AuthModule, StorageModule],
  controllers: [QuoteIntakeController, OrderReorderController],
  providers: [
    IntakeAuthentication,
    AiIntakeService,
    QuoteIntakeService,
    { provide: IntakeProvider, useClass: QwenIntakeProvider },
    { provide: KeywordJudge, useClass: QwenKeywordJudge },
    SpecReaderService,
    { provide: SpecTranscriber, useClass: QwenSpecTranscriber },
    SpecParserService,
    { provide: SpecTextExtractor, useClass: PopplerSpecTextExtractor },
  ],
  exports: [AiIntakeService, IntakeAuthentication, QuoteIntakeService],
})
export class AiIntakeModule {}
