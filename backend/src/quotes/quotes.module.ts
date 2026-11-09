import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiIntakeModule } from '../ai/ai-intake.module';
import { AuthModule } from '../auth/auth.module';
import {
  createDfmExplanationModel,
  DFM_EXPLANATION_MODEL,
  DfmExplanationRunner,
} from './dfm-explanation.runner';
import { HistoryEmbeddingJob } from './history-embedding';
import { QuoteAccess } from './quote-access';
import { QuoteExpiry } from './quote-expiry';
import {
  createShapeEmbeddingProvider,
  QuoteRagService,
  ShapeEmbeddingProvider,
} from './quote-rag.service';
import { QuoteService } from './quote.service';
import { QuotesController } from './quotes.controller';

@Module({
  imports: [AiIntakeModule, AuthModule],
  controllers: [QuotesController],
  providers: [
    QuoteAccess,
    QuoteService,
    QuoteRagService,
    QuoteExpiry,
    HistoryEmbeddingJob,
    {
      provide: ShapeEmbeddingProvider,
      useFactory: createShapeEmbeddingProvider,
    },
    {
      provide: DFM_EXPLANATION_MODEL,
      useFactory: createDfmExplanationModel,
      inject: [ConfigService],
    },
    DfmExplanationRunner,
  ],
  exports: [QuoteService, QuoteRagService, DfmExplanationRunner],
})
export class QuotesModule {}
